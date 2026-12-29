import { otpPolicy, requiredIdentifiers } from "../../settings/auth-settings.js";
import { completePhoneNumber } from "../../../utils/phone.js";
import { customersExport } from "../../export/definitions/customers.export.js";
import type { Prisma, UserStatus } from "../../../generated/prisma/client.js";
import {
  findUserHoldingProfileValue,
  listActiveProfileFields,
} from "../../../repositories/user/profile-field.repository.js";
import { liveRoleIdsForUser } from "../../../repositories/authz/role.repository.js";
import { effectiveFields } from "../../user/profile-fields/effective.js";
import { validateProfileValues } from "../../user/profile-fields/values.js";
import { isEnabledLocale } from "../../i18n/locale-settings.js";
import { defineImporter } from "../define.js";
import { CUSTOMER_ADDRESS_COLUMNS } from "../../export/definitions/customer-address.columns.js";
import { ADDRESS_KEPT, addressOutcome, writeAddress } from "./customer-address.js";
import type { ImportCellError, ImportRunContext, ImportValue, MatchResult } from "../types.js";

/**
 * The customer importer (M57 T57.1) — the one importer with a customer behind
 * it rather than an operator's afternoon.
 *
 * A white-label instance cannot be sold until it can bring its people in, and
 * "here is our customer list as a spreadsheet" is the first thing a migration
 * hands over. Everything else in this milestone improves a day's work; this
 * decides whether a second instance can be delivered at all.
 *
 * ## Its columns are `people.customers`' columns, and nothing here declares one
 *
 * `exporterKey` points at the customer export and the engine derives the set —
 * same keys, same labels, same types, same order. There is no second list to
 * drift, which is what makes a round trip provable rather than hoped for.
 *
 * ## What it may write is a much shorter list than what it can read
 *
 * Twelve columns arrive beside the default address (`customer-address.ts`); five are writable. The seven refusals are each a
 * decision rather than an omission, and they fall into three groups.
 *
 * **The identity (`email`).** It is the match column, and a writable match
 * column lets a corrected spreadsheet RENAME an account instead of updating it
 * — the same move `prices.import.ts` refuses for a price's product. There is a
 * second reason here and it is the stronger one: changing an address is an
 * account-security act with a verification flow behind it (`pendingEmail`,
 * `pendingEmailTokenHash`, `pendingEmailExpiresAt`). A bulk upload that could
 * reassign an address would be a way past that flow, and a way to point a
 * password reset at an address the account holder never confirmed.
 *
 * **Or the phone, where the row has no email (#1383).** An instance may require
 * only a phone of an account (M80 T80.16), and its export writes an empty email
 * cell for such an account, so the file has to be able to name it by the other
 * unique column or the list goes out and cannot come back. The email comes
 * first wherever a row carries one, which leaves every file of an instance that
 * requires an email reading as it did. A row named by its phone cannot change
 * that phone, for the reason an email cannot be changed: a different number
 * names a different account. Only a row named by its email writes the phone.
 *
 * A phone is held to the storage form (`utils/phone.ts`), as every other door
 * that writes `users.phone` holds it: E.164, a national number completed with
 * the instance's `auth_default_calling_code` and refused where there is none.
 * A number stored as it was typed would match no sign-in and no second import
 * of itself.
 *
 * **The computed columns** (`orderCount`, `orderTotalMinor`,
 * `orderTotalCurrency`) have no stored home. `define.ts` refuses an importer
 * that leaves one writable, so this is enforced at boot rather than asserted
 * here.
 *
 * **The recorded decisions** (`createdAt`, `consentStatus`, `consentSource`).
 * `createdAt` is when an account came into existence, which a file cannot
 * change retroactively. Consent is the important one, and it is D57.2: an
 * import that writes `consentStatus` is a spreadsheet that can manufacture
 * consent, and it is exactly the artefact somebody would produce to justify a
 * mailing after the fact. Newsletter consent is changed where it was given —
 * through the subscription surface, which records a source and a timestamp —
 * and never in bulk from a file. The export still CARRIES the column, because
 * an operator reconciling a list needs to see the recorded state; carrying it
 * and writing it are different rights.
 *
 * ## A blank cell leaves the stored value alone (D57.13)
 *
 * `coerce.ts` gives `null` for every blank, and a definition decides what that
 * means. Here it means "not supplied", never "clear this". A spreadsheet cannot
 * distinguish "I deleted this because it should be empty" from "this column was
 * not part of what I was correcting", and guessing the first deletes somebody's
 * phone number on the strength of a column an operator never looked at. The
 * safe direction costs an operator a manual edit to clear a field; the other
 * direction costs a customer their contact details.
 *
 * It is also what keeps the round trip lossless: the export writes an empty
 * cell for a null name, the import reads it as "not supplied", the value stays
 * null, and the row is a SKIP rather than an update that changes nothing.
 *
 * ## `out_of_scope` means "that address is not a customer's"
 *
 * `User` is `global_()` in `scoped-tables.ts` — an account is the instance's,
 * not a tenant's — so the organisation narrowing that produces `out_of_scope`
 * for a price never fires here. The third case is not unreachable, though, and
 * what reaches it matters more: the customer export filters `role: CUSTOMER`,
 * so an address belonging to an ADMIN is a record this importer must not touch.
 *
 * Neither of the other two answers is safe for it. `matched` would let a file
 * of customers edit a back-office account's name, phone and status — an
 * operator with `users.edit` and no business near the staff list, changing it
 * through a spreadsheet. `none` would try to create a second account on a
 * unique address and fail with a constraint violation carrying no row number.
 * So it is refused and reported, which is the answer the type was shaped for.
 */

/** Text for a column, treating blank and absent as the same empty string. */
function text(values: Record<string, ImportValue>, key: string): string {
  const value = values[key];
  return value === null || value === undefined ? "" : String(value).trim();
}

/**
 * True when the column carried no value at all — D57.13's "not supplied".
 *
 * Distinct from `text() === ""` only in intent, and worth its own name because
 * every writable column below reads it and the whole blank policy turns on it.
 */
function absent(values: Record<string, ImportValue>, key: string): boolean {
  const value = values[key];
  return value === null || value === undefined || String(value).trim() === "";
}

/**
 * The instance's own profile fields, as the export names them (T57.4a).
 *
 * `customers.export.ts` emits one `profile:<key>` column per
 * `ProfileFieldDefinition` and reads its value out of `User.metadata`. Those
 * columns are DATA, so they are not knowable at boot and reach this importer
 * through `dynamicColumns` — which is exactly why an importer's column set can
 * no longer be the exporter's static list.
 *
 * They are writable. A migration's whole point is bringing a customer's answers
 * with them, and the alternative was an export that carries a column the paired
 * import silently drops.
 */
const PROFILE_PREFIX = "profile:";

/**
 * The profile answers this row supplies, keyed as `metadata` stores them.
 *
 * D57.13's blank policy, unchanged: a column the file OMITS leaves the stored
 * answer alone, and so does a blank cell. Clearing an answer through a
 * spreadsheet is not offered, because the two cases a file cannot tell apart —
 * "I did not fill this in" and "delete what is there" — have very different
 * consequences and only one of them is recoverable.
 */
function profileEdits(values: Record<string, ImportValue>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of Object.keys(values)) {
    if (!key.startsWith(PROFILE_PREFIX) || absent(values, key)) continue;
    out[key.slice(PROFILE_PREFIX.length)] = text(values, key);
  }
  return out;
}

/**
 * The profile answers this row would store, decided by the profile surface itself.
 *
 * 🔒 The whole point. A profile field carries a TYPE, a configuration, a role
 * audience and sometimes a uniqueness rule, and every one of them is enforced
 * by `validateProfileValues` — which is what both existing write paths use, a
 * person editing their own profile and an operator editing theirs. Merging the
 * file's strings straight into `metadata` would have made this importer the
 * third write path and the only one obeying none of it: a date field holding
 * "next tuesday", a select holding an option that was never offered, a unique
 * field holding somebody else's value, and a question this customer was never
 * asked answered anyway.
 *
 * So the file goes through the same function, and what it returns is what gets
 * stored — the COERCED bag, not the raw one. Validating with one rule and
 * writing another value is the failure that looks most like success.
 *
 * `errors` is keyed by field; the caller turns it into cell errors against the
 * `profile:` columns, so an operator is told which cell to fix.
 */
async function profileOutcome(
  values: Record<string, ImportValue>,
  existingId: string | null,
  storedMetadata: Record<string, unknown>,
): Promise<{ metadata: Record<string, unknown>; errors: ImportCellError[] }> {
  const patch = profileEdits(values);
  if (Object.keys(patch).length === 0) return { metadata: storedMetadata, errors: [] };

  const declared = await listActiveProfileFields();
  if (declared.length === 0) return { metadata: { ...storedMetadata, ...patch }, errors: [] };

  // The SUBJECT's roles, on the precedent `resolveProfileMetadata` sets: the
  // field set describes the person being edited. A row that creates an account
  // has none yet, which is the correct answer rather than a missing one.
  const roleIds = existingId ? await liveRoleIdsForUser(existingId) : new Set<string>();
  // `operator`, not `profile`: this is the back office writing somebody's
  // record, and a field only the operator surface asks must be importable by
  // the operator who exported it.
  const effective = effectiveFields(declared, roleIds, "operator");
  const { metadata, errors } = validateProfileValues(declared, effective, storedMetadata, patch);

  const cells = Object.entries(errors).map(([key, message]) => ({
    column: `${PROFILE_PREFIX}${key}`,
    key: message,
    value: patch[key] ?? "",
  }));
  if (cells.length > 0) return { metadata, errors: cells };

  // Uniqueness is not a database constraint here — the values live in a JSON
  // bag — so nothing else would catch it. Reported as a cell error rather than
  // thrown, so the operator is told which column and which value rather than
  // "row 412 could not be saved".
  for (const { definition } of effective) {
    if (!definition.isUnique) continue;
    const value = metadata[definition.key];
    if (typeof value !== "string" || value === "") continue;
    const holder = await findUserHoldingProfileValue(
      definition.key,
      value,
      existingId ?? undefined,
    );
    if (holder) {
      cells.push({
        column: `${PROFILE_PREFIX}${definition.key}`,
        key: "transfer.import.customer.profile_not_unique",
        value,
      });
    }
  }
  return { metadata, errors: cells };
}

/** The statuses a customer account can be in — `UserStatus`, spelled once. */
const STATUSES: readonly UserStatus[] = ["ACTIVE", "DISABLED"];

function isStatus(value: string): value is UserStatus {
  return (STATUSES as readonly string[]).includes(value);
}

/**
 * Deliberately loose, and that is the point.
 *
 * The address is the match key, so what matters is that it is the same string
 * the export wrote, not that it satisfies somebody's idea of a valid mailbox.
 * A stricter pattern would refuse addresses that exist — RFC 5321 permits far
 * more than the common regex admits — and refusing a real customer's row on a
 * migration is a worse failure than accepting an odd-looking one that simply
 * matches nothing.
 */
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * The storage form of a phone cell, or null where it is not a complete number.
 *
 * `readOtpIdentifier` reads a sign-in box through the same function and the
 * same setting, so a number a file brings in is the number its owner will type.
 */
async function storagePhone(typed: string): Promise<string | null> {
  return completePhoneNumber(typed, (await otpPolicy()).defaultCallingCode);
}

/**
 * Find the account this row refers to: by its email, else by its phone.
 *
 * Deliberately UNSCOPED by role, then compared — the same shape `findPrice`
 * uses for organisations. Looking only for customers would answer "not found"
 * for an operator's address, and "not found" is what makes an importer create
 * a second account on a unique column.
 *
 * Never by both. A row with an email is that email's account or a new one; its
 * phone is then a value to write, and `validateCustomerRow` refuses it where
 * it is somebody else's. Falling back to the phone for an email nothing matches
 * would attach an address to an account whose holder never confirmed it.
 */
async function findCustomer(
  values: Record<string, ImportValue>,
  context: ImportRunContext,
): Promise<MatchResult> {
  const email = text(values, "email").toLowerCase();
  const phone = email || absent(values, "phone") ? null : await storagePhone(text(values, "phone"));
  if (!email && !phone) return { kind: "none" };

  const user = await context.tx.user.findUnique({
    where: email ? { email } : { phone: phone! },
    select: { id: true, role: true },
  });
  if (!user) return { kind: "none" };
  if (user.role !== "CUSTOMER") return { kind: "out_of_scope" };
  return { kind: "matched", id: user.id };
}

/** Everything the column types cannot express. */
async function validateCustomerRow(
  values: Record<string, ImportValue>,
  context: ImportRunContext,
): Promise<ImportCellError[]> {
  const errors: ImportCellError[] = [];

  // What names the account: the email where the row has one, else the phone.
  const email = text(values, "email");
  const namedByPhone = email === "" && !absent(values, "phone");
  if (email === "" && !namedByPhone) {
    errors.push({ column: "email", key: "transfer.import.customer.identifier_missing", value: "" });
  } else if (!namedByPhone && !EMAIL_SHAPE.test(email.toLowerCase())) {
    errors.push({ column: "email", key: "transfer.import.customer.invalid_email", value: email });
  }

  if (!absent(values, "status")) {
    const status = text(values, "status").toUpperCase();
    if (!isStatus(status)) {
      errors.push({
        column: "status",
        key: "transfer.import.customer.unknown_status",
        value: text(values, "status"),
      });
    }
  }

  if (!absent(values, "locale")) {
    const locale = text(values, "locale");
    // Reads the instance's own configuration rather than a list written here.
    // A locale nobody has enabled is a preference nothing renders in, and
    // storing it would make a customer's language silently the fallback.
    if (!(await isEnabledLocale(locale))) {
      errors.push({
        column: "locale",
        key: "transfer.import.customer.locale_not_enabled",
        value: locale,
      });
    }
  }

  // Asked once, here, and read by everything below: the phone's owner, the
  // profile answers and what a new account owes all turn on which account the
  // row names.
  const match = await findCustomer(values, context);
  const matched =
    match.kind === "matched"
      ? await context.tx.user.findUnique({
          where: { id: match.id },
          select: { phone: true, metadata: true },
        })
      : null;

  if (!absent(values, "phone")) {
    const typed = text(values, "phone");
    const phone = await storagePhone(typed);
    if (!phone) {
      // A number an earlier import stored as it was typed comes back out of
      // the export as it was stored. It is not written again, so it is not
      // refused: an unmodified export must import as no change (T57.1 AC1).
      if (matched?.phone !== typed) {
        errors.push({
          column: "phone",
          key: "transfer.import.customer.invalid_phone",
          value: typed,
        });
      }
    } else {
      // 🔒 `User.phone` is `@unique`. Without this the row reaches `apply`, the
      // database raises P2002, and the operator is told "row 412 could not be
      // saved" with no idea that the number belongs to somebody else. The check
      // costs one indexed read on a column that already has the index.
      const holder = await context.tx.user.findUnique({
        where: { phone },
        select: { id: true },
      });
      if (holder && !(match.kind === "matched" && match.id === holder.id)) {
        errors.push(
          namedByPhone
            ? // The number is the row's name and its holder is not a customer.
              // Said here, on the column that named it: the engine would put
              // the same refusal on the first match column, an empty email.
              { column: "phone", key: "transfer.import.row.out_of_scope", value: typed }
            : { column: "phone", key: "transfer.import.customer.phone_taken", value: typed },
        );
      }
    }
  }

  // The profile answers, decided by the profile surface's own rules (T57.4a).
  // Asked HERE rather than in `apply`, because `apply`'s only way to reject a
  // row is to throw, and a thrown error reaches the operator as "row 412 could
  // not be saved" with no column and no reason. The same function runs again in
  // `apply` for the value it returns — one rule, asked twice, rather than one
  // rule for the refusal and another for the write.
  const stored = (matched?.metadata ?? {}) as Record<string, unknown>;
  const profile = await profileOutcome(values, match.kind === "matched" ? match.id : null, stored);
  errors.push(...profile.errors);

  const address = await addressOutcome(
    values,
    match.kind === "matched" ? match.id : null,
    context,
    storagePhone,
  );
  if (address.kind === "refused") errors.push(...address.errors);

  // A row that would CREATE an account is the whole account, so it carries
  // what this instance requires of one (M80 T80.16), whichever of the two it
  // is named by. An existing account is left as it is: a file cannot clear a
  // phone, and it never writes an email.
  if (match.kind !== "matched") {
    const required = await requiredIdentifiers();
    if (absent(values, "phone") && required.includes("phone")) {
      errors.push({ column: "phone", key: "transfer.import.customer.phone_required", value: "" });
    }
    if (namedByPhone && required.includes("email")) {
      errors.push({ column: "email", key: "transfer.import.customer.email_required", value: "" });
    }
  }

  return errors;
}

/** The four columns an import may write, typed rather than a string bag. */
interface WritableFields {
  firstName?: string;
  lastName?: string;
  phone?: string;
  locale?: string;
}

/**
 * What this row would write, with absent columns left out entirely.
 *
 * Returning the sparse object rather than a full row is what makes D57.13 true
 * in one place: a column that is not here is not compared for the skip
 * decision and is not passed to the update, so "not supplied" cannot become
 * "set to null" by an oversight further down.
 */
async function writable(values: Record<string, ImportValue>): Promise<WritableFields> {
  const out: WritableFields = {};
  if (!absent(values, "firstName")) out.firstName = text(values, "firstName");
  if (!absent(values, "lastName")) out.lastName = text(values, "lastName");
  if (!absent(values, "phone")) {
    // The storage form. `validateRow` lets an incomplete number through only
    // where it is what the account already stores, and writing that back is
    // the comparison below finding nothing to change.
    const typed = text(values, "phone");
    out.phone = (await storagePhone(typed)) ?? typed;
  }
  if (!absent(values, "locale")) out.locale = text(values, "locale");
  // No `status`: it is read-only here (F-076).
  return out;
}

export const customersImport = defineImporter(
  {
    key: "people.customers",
    label: "Customers",
    labelKey: "commerce_transfer.import.people_customers.label",
    description:
      "Correct customer names, phone numbers and language from a spreadsheet, and bring new " +
      "customers in. An account's status is not written: block or unblock it in the panel. The email address identifies the account and is never written; a row " +
      "with no email is identified by its phone number. Newsletter consent is carried in the file " +
      "and never written either. The default address may be carried too: one the customer changed is " +
      "left as it is.",
    descriptionKey: "commerce_transfer.import.people_customers.description",
    exporterKey: "people.customers",
    // The WRITE permission. `users.export` lets an operator take the list out;
    // putting one back changes what the shop knows about its people.
    permission: "users.edit",
    instanceOnly: true,
    model: "User",
    readOnly: [
      // The identity, and an account-security boundary — see the header.
      "email",
      // Computed by the exporter; `define.ts` refuses an importer that omits
      // these three, so they are here to satisfy a guard rather than by taste.
      "orderCount",
      "orderTotalMinor",
      "orderTotalCurrency",
      // Recorded facts a file may not rewrite. Consent is D57.2.
      "createdAt",
      "consentStatus",
      "consentSource",
      // Blocking an account is `users.block`'s act, and it ends the account's
      // sessions; a file under `users.edit` did neither (F-076). The panel's
      // block and unblock are the way to change it.
      "status",
    ],
    // The default address (#66). A file from before it, or of a shop that keeps
    // none, has no such columns and is read as it was.
    optional: CUSTOMER_ADDRESS_COLUMNS.map((column) => column.key),
    // In precedence order, and `phone` is deliberately not read-only: a row
    // named by its email may still correct the number (see the header).
    // Either names an account, so a file owes one of the two columns and may
    // leave the other out altogether (`anyOf`).
    match: { columns: ["email", "phone"], anyOf: true, find: findCustomer },
    validateRow: validateCustomerRow,

    apply: async (values, existing, context) => {
      const wanted = await writable(values);
      const hasProfile = Object.keys(profileEdits(values)).length > 0;

      if (existing) {
        const current = await context.tx.user.findUniqueOrThrow({
          where: { id: existing.id },
          select: {
            firstName: true,
            lastName: true,
            phone: true,
            status: true,
            locale: true,
            metadata: true,
          },
        });
        const stored = (current.metadata ?? {}) as Record<string, unknown>;
        // The MERGED bag the profile surface would have produced. Merged rather
        // than replaced, and merged by that function rather than here: `metadata`
        // is a shared blob holding more than the profile fields, so writing the
        // file's answers as the whole object would delete whatever else the
        // account carries — silently, and for every row.
        const merged = hasProfile
          ? (await profileOutcome(values, existing.id, stored)).metadata
          : stored;

        // A row whose supplied values already match is a SKIP, not an update that
        // writes the same bytes back. That is what keeps an unmodified re-import
        // at zero changes and keeps the change history free of a thousand rows
        // that changed nothing — and `User` IS history-tracked, so the noise
        // would be durable. The profile bag is compared AFTER coercion, so a
        // re-imported export whose date cell reads back in a different notation
        // is still recognised as unchanged.
        const same =
          Object.entries(wanted).every(
            ([key, value]) => (current[key as keyof typeof current] ?? "") === value,
          ) && JSON.stringify(merged) === JSON.stringify(stored);
        const address = await addressOutcome(values, existing.id, context, storagePhone);
        const addressWritten = await writeAddress(address, existing.id, context);
        if (same) {
          return {
            action: addressWritten ? "update" : "skip",
            recordId: existing.id,
            model: "User",
            ...(address.kind === "kept" ? { reason: ADDRESS_KEPT } : {}),
          };
        }

        // #253: the verified mark said the owner proved they hold the number. A
        // file that moves the account to another number proves nothing about it,
        // and a verified number is a way in and a way to step up, so the mark goes
        // in the same write as the number.
        const movesPhone = wanted.phone !== undefined && wanted.phone !== (current.phone ?? "");
        await context.tx.user.update({
          where: { id: existing.id },
          data: {
            ...wanted,
            ...(movesPhone ? { phoneVerifiedAt: null } : {}),
            ...(hasProfile ? { metadata: merged as Prisma.InputJsonValue } : {}),
          },
        });
        return { action: "update", recordId: existing.id, model: "User" };
      }

      const email = text(values, "email").toLowerCase();
      const created = await context.tx.user.create({
        data: {
          // Absent, not empty, on a row named by its phone: the column is
          // unique, and one empty string would be the only account without an
          // email the instance could ever hold.
          ...(email ? { email } : {}),
          // Customers, never operators. The export filters on this and the
          // import states it: a file of customers cannot mint a back-office
          // account by carrying a column nobody looked at.
          role: "CUSTOMER",
          // No password hash and no `emailVerifiedAt`: an imported account cannot
          // authenticate until its owner completes a reset, which is the only
          // honest state for an account nobody has proved they hold. Setting
          // either would be the migration handing out working credentials.
          ...wanted,
          ...(hasProfile
            ? {
                metadata: (await profileOutcome(values, null, {}))
                  .metadata as Prisma.InputJsonValue,
              }
            : {}),
        },
      });
      await writeAddress(
        await addressOutcome(values, null, context, storagePhone),
        created.id,
        context,
      );
      return { action: "create", recordId: created.id, model: "User" };
    },
  },
  customersExport,
);
