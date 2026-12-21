import type { CustomerTaxProfile } from "../../../generated/prisma/client.js";
import {
  findCustomerTaxProfile,
  upsertCustomerTaxProfile,
} from "../../../repositories/commerce/customer-tax-profile.repository.js";
import { ValidationError } from "../../../utils/app-error.js";
import { patchedValue } from "../../../utils/patch.js";
import { maskVatId, validateVatIdFormat } from "./vat-id.js";
import { validateVatId } from "./vat-id-validator.js";
import type { BuyerTaxStatus, VatIdRecord, VatIdValidationSource } from "./treatment.js";

/**
 * A buyer's tax status (M29 T29.8) — the bridge between the stored profile and
 * the pure treatment engine.
 *
 * Two invariants live here rather than in the callers:
 *
 *  - **A VAT id is never stored unchecked.** Saving one runs the offline format
 *    check (422 on failure) and then the registry, and the outcome — including
 *    "the registry was unreachable" — is written alongside it. Nothing later has
 *    to guess how trustworthy the number is.
 *  - **A VAT id is PII.** `describeCustomerTaxProfile` masks it unless the
 *    reader is the owner or an admin who may manage orders, and the log lines
 *    around it carry only the mask.
 */

export interface CustomerTaxProfileInput {
  isBusiness?: boolean;
  businessName?: string | null;
  vatId?: string | null;
  taxExempt?: boolean;
  exemptionReference?: string | null;
  exemptionValidUntil?: Date | null;
  exemptionNote?: string | null;
}

export interface CustomerTaxProfileDTO {
  isBusiness: boolean;
  businessName: string | null;
  /** Masked (`DE•••••••76`) for a reader who may not see the full id. */
  vatId: string | null;
  vatIdCountry: string | null;
  vatIdValid: boolean | null;
  vatIdValidatedAt: string | null;
  vatIdValidationSource: string | null;
  vatIdRegisteredName: string | null;
  /** What an operator wrote on confirming it by hand. Only operators are served it. */
  vatIdConfirmationNote?: string | null;
  /** Whether this id currently qualifies for a reverse charge. */
  vatIdConfirmed: boolean;
  taxExempt: boolean;
  exemptionReference: string | null;
  exemptionValidUntil: string | null;
  exemptionNote: string | null;
}

const VALIDATION_SOURCES: readonly VatIdValidationSource[] = ["format", "vies", "manual"];

function readSource(raw: string | null): VatIdValidationSource {
  return VALIDATION_SOURCES.find((source) => source === raw) ?? "format";
}

/** The stored row, as the treatment engine's `vatId` record. */
export function toVatIdRecord(profile: CustomerTaxProfile | null): VatIdRecord | null {
  if (!profile?.vatId) return null;
  const source = readSource(profile.vatIdValidationSource);
  return {
    vatId: profile.vatId,
    countryCode: profile.vatIdCountry,
    valid: profile.vatIdValid === true,
    source,
    validatedAt: profile.vatIdValidatedAt,
    // Format-only is exactly the "we could not confirm it" state.
    unverified: source === "format",
  };
}

/**
 * The buyer's status as `decideTaxTreatment` consumes it. `groupTaxExempt` is a
 * parameter rather than a lookup because customer groups land in T29.10 — the
 * seam is already here so that task only has to supply the flag.
 */
export function toBuyerTaxStatus(
  profile: CustomerTaxProfile | null,
  options: { groupTaxExempt?: boolean } = {},
): BuyerTaxStatus {
  return {
    isBusiness: profile?.isBusiness === true,
    vatId: toVatIdRecord(profile),
    ...(options.groupTaxExempt === undefined ? {} : { groupTaxExempt: options.groupTaxExempt }),
    certificate:
      profile?.taxExempt && profile.exemptionReference
        ? {
            reference: profile.exemptionReference,
            validUntil: profile.exemptionValidUntil,
            note: profile.exemptionNote,
          }
        : null,
  };
}

/** Load a buyer's status directly. A user with no profile is simply a consumer. */
export async function getBuyerTaxStatus(
  userId: string | null | undefined,
  options: { groupTaxExempt?: boolean } = {},
): Promise<BuyerTaxStatus> {
  if (!userId) return { isBusiness: false, vatId: null, certificate: null };
  return toBuyerTaxStatus(await findCustomerTaxProfile(userId), options);
}

export function getCustomerTaxProfile(userId: string): Promise<CustomerTaxProfile | null> {
  return findCustomerTaxProfile(userId);
}

export interface SaveCustomerTaxProfileOptions {
  at?: Date;
  /** Re-ask the registry even when the id has not changed. */
  revalidate?: boolean;
}

/**
 * Write a buyer's profile. A supplied VAT id is format-checked (422 when it
 * fails) and then confirmed remotely if a provider is installed; clearing it
 * clears every validation field with it, so a stale confirmation can never
 * outlive the number it belonged to.
 */
export async function saveCustomerTaxProfile(
  userId: string,
  input: CustomerTaxProfileInput,
  options: SaveCustomerTaxProfileOptions = {},
): Promise<CustomerTaxProfile> {
  const at = options.at ?? new Date();
  const existing = await findCustomerTaxProfile(userId);

  if (input.exemptionValidUntil && Number.isNaN(input.exemptionValidUntil.getTime())) {
    throw new ValidationError({ exemptionValidUntil: "tax.invalid_date" });
  }
  // 🔴 #831's shape on this surface, and the cost here is a state rather than a
  // refusal. `??` fell back on the STORED reference, so
  // `{ taxExempt: true, exemptionReference: null }` passed this guard on a
  // certificate the same request then cleared — leaving exactly the profile the
  // guard exists to forbid, with a 200 and nothing said. Reading the request's
  // flag alone had the same hole from the other side: clearing the reference on
  // an already-exempt profile never reached the guard at all.
  //
  // So the guard asks what the request LEAVES BEHIND, and it asks whenever the
  // request names either half. A request that names neither is not judged on
  // it: refusing an unrelated edit because the stored row is already in a state
  // this code can no longer create would be a second defect wearing the repair
  // as a disguise.
  if (input.taxExempt !== undefined || input.exemptionReference !== undefined) {
    const taxExempt = patchedValue(input.taxExempt, existing?.taxExempt ?? false);
    const reference = patchedValue(input.exemptionReference, existing?.exemptionReference ?? null);
    if (taxExempt === true && !reference) {
      throw new ValidationError({ exemptionReference: "tax.exemption_reference_required" });
    }
  }

  const data: Parameters<typeof upsertCustomerTaxProfile>[1] = {
    ...(input.isBusiness === undefined ? {} : { isBusiness: input.isBusiness }),
    ...(input.businessName === undefined ? {} : { businessName: input.businessName }),
    ...(input.taxExempt === undefined ? {} : { taxExempt: input.taxExempt }),
    ...(input.exemptionReference === undefined
      ? {}
      : { exemptionReference: input.exemptionReference }),
    ...(input.exemptionValidUntil === undefined
      ? {}
      : { exemptionValidUntil: input.exemptionValidUntil }),
    ...(input.exemptionNote === undefined ? {} : { exemptionNote: input.exemptionNote }),
  };

  if (input.vatId !== undefined) {
    const trimmed = input.vatId?.trim() ?? "";
    if (trimmed.length === 0) {
      Object.assign(data, {
        vatId: null,
        vatIdCountry: null,
        vatIdValid: null,
        vatIdValidatedAt: null,
        vatIdValidationSource: null,
        vatIdRegisteredName: null,
        vatIdConfirmationNote: null,
      });
    } else if (
      options.revalidate !== true &&
      existing?.vatId === validateVatIdFormat(trimmed).normalized &&
      existing?.vatIdValidatedAt != null
    ) {
      // The number on file, sent back with the rest of the form (F-145). What was
      // found out about it stands: checking it again replaced an operator's own
      // confirmation, and the person was charged VAT again.
    } else {
      const record = await validateVatId(trimmed, { at, force: options.revalidate === true });
      if (!record.valid && record.source === "format" && !record.unverified) {
        throw new ValidationError({ vatId: `tax.vat_id_${record.formatReason ?? "invalid"}` });
      }
      Object.assign(data, {
        vatId: record.vatId,
        vatIdCountry: record.countryCode,
        vatIdValid: record.valid,
        vatIdValidatedAt: record.validatedAt,
        vatIdValidationSource: record.source,
        vatIdRegisteredName: record.name ?? null,
        vatIdConfirmationNote: null,
      });
    }
  } else if (options.revalidate === true && existing?.vatId) {
    const record = await validateVatId(existing.vatId, { at, force: true });
    Object.assign(data, {
      vatIdValid: record.valid,
      vatIdValidatedAt: record.validatedAt,
      vatIdValidationSource: record.source,
      vatIdRegisteredName: record.name ?? null,
      vatIdConfirmationNote: null,
    });
  }

  return upsertCustomerTaxProfile(userId, data);
}

/**
 * An admin's manual confirmation: they checked the id out of band and vouch for
 * it. Recorded as `manual`, which — unlike `format` — does grant a reverse
 * charge, so it is deliberately a separate, audited action.
 */
export async function confirmCustomerVatIdManually(
  userId: string,
  options: { valid: boolean; at?: Date; note?: string | null } = { valid: true },
): Promise<CustomerTaxProfile> {
  const existing = await findCustomerTaxProfile(userId);
  if (!existing?.vatId) {
    throw new ValidationError({ vatId: "tax.vat_id_empty" });
  }
  return upsertCustomerTaxProfile(userId, {
    vatIdValid: options.valid,
    vatIdValidatedAt: options.at ?? new Date(),
    vatIdValidationSource: "manual",
    ...(options.note === undefined ? {} : { vatIdConfirmationNote: options.note }),
  });
}

/**
 * The read DTO.
 *
 * `reveal` is granted to the OWNER — they typed the number — and to an admin
 * holding `users.tax_confirm.create`, because vouching for a number is a
 * statement about the digits (#964). Every other admin reader gets the masked
 * projection, which had no caller at all until this wave: all five call sites
 * passed `true`, so this branch described a control that did not exist.
 */
export function describeCustomerTaxProfile(
  profile: CustomerTaxProfile | null,
  options: { reveal?: boolean; forOperator?: boolean } = {},
): CustomerTaxProfileDTO {
  const record = toVatIdRecord(profile);
  return {
    isBusiness: profile?.isBusiness === true,
    businessName: profile?.businessName ?? null,
    vatId: options.reveal ? (profile?.vatId ?? null) : maskVatId(profile?.vatId),
    vatIdCountry: profile?.vatIdCountry ?? null,
    vatIdValid: profile?.vatIdValid ?? null,
    vatIdValidatedAt: profile?.vatIdValidatedAt?.toISOString() ?? null,
    vatIdValidationSource: profile?.vatIdValidationSource ?? null,
    vatIdRegisteredName: profile?.vatIdRegisteredName ?? null,
    ...(options.forOperator
      ? { vatIdConfirmationNote: profile?.vatIdConfirmationNote ?? null }
      : {}),
    vatIdConfirmed: record !== null && record.valid && !record.unverified,
    taxExempt: profile?.taxExempt === true,
    exemptionReference: profile?.exemptionReference ?? null,
    exemptionValidUntil: profile?.exemptionValidUntil?.toISOString() ?? null,
    exemptionNote: profile?.exemptionNote ?? null,
  };
}
