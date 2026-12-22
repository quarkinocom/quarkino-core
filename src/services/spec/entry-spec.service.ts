import { refusingStale } from "../../utils/stale-write.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { findEntryInOrganization } from "../../repositories/content/entry.repository.js";
import type { AdminAccess } from "../authz/admin-access.js";
import {
  findAssembledFormByKey,
  findEntrySpec,
  replaceEntrySpecValues,
  valuesForEntry,
} from "../../repositories/spec/spec.repository.js";
import {
  toResolvedSpecKey,
  toSpecFormDetail,
  type SpecFormDetail,
} from "../../models/spec/spec.mappers.js";
import type { ResolvedSpecKey } from "../../models/spec/spec.types.js";
import { validateSpecValues } from "./spec-validation.js";
import { specDisableFilter } from "./effective-keys.js";
import { resolveEntrySpecForm } from "./spec-read.service.js";
import { bustContentPagesForEntry } from "../content/content-page.service.js";
import { BadRequestError, NotFoundError, ValidationError } from "../../utils/app-error.js";

/**
 * The entry, narrowed by the caller (#866).
 *
 * 🔴 This was `findEntryById(id, { viewer: SYSTEM_VIEWER })` — a resolver whose
 * own doc block says it has no organisation axis and that an admin surface
 * reaches `findEntryInOrganization` instead. So it 404'd an id that exists
 * nowhere, which is what made it look finished, and answered 200 for an id that
 * exists in ANOTHER organisation. Both of this module's admin entry points came
 * through here, so the read leaked another tenant's spec values and the write
 * set them.
 *
 * `SYSTEM_VIEWER` was the second half: it reads as "sees restricted rows", so
 * an entry hidden from this operator by `visibleToRoleIds` was also readable.
 * The caller's own viewer travels in `access`.
 */
async function loadEntry(id: string, access: AdminAccess) {
  const entry = await findEntryInOrganization(id, access);
  if (!entry) throw new NotFoundError({ messageKey: "entry.not_found" });
  return entry;
}

export interface EntrySpecView {
  formKey: string | null;
  form: SpecFormDetail | null;
  values: Record<string, unknown>;
  disabledGroupIds: string[];
  disabledKeyIds: string[];
  version: string | null;
}

/** The editor's fill view: resolved (active-only) form + current values + disable lists. */
export async function getEntrySpecForAdmin(
  entryId: string,
  access: AdminAccess,
): Promise<EntrySpecView> {
  const entry = await loadEntry(entryId, access);
  const form = await resolveEntrySpecForm(entry.id, entry.contentTypeId);
  const spec = await findEntrySpec(entryId);
  const rows = await valuesForEntry(entryId);
  const assembled = form ? await findAssembledFormByKey(form.key, true) : null;
  // F-358: only the keys of the form as it stands. A retired key's answer is
  // kept in the table (bringing the key back brings it back) but is not part of
  // the sheet: sending it back is refused as "not in the form".
  const liveKeyIds = new Set(assembled?.groups.flatMap((g) => g.keys.map((k) => k.id)));
  const values: Record<string, unknown> = {};
  for (const row of rows) if (liveKeyIds.has(row.specKeyId)) values[row.specKeyId] = row.value;

  return {
    formKey: form?.key ?? null,
    form: assembled ? toSpecFormDetail(assembled) : null,
    values,
    disabledGroupIds: spec?.disabledGroupIds ?? [],
    disabledKeyIds: spec?.disabledKeyIds ?? [],
    version: spec?.updatedAt.toISOString() ?? null,
  };
}

export interface PutEntrySpecBody {
  /** The version the change is based on: null for a sheet never saved (#95). */
  version?: string | null;
  values?: Record<string, unknown>;
  disabledGroupIds?: string[];
  disabledKeyIds?: string[];
}

/**
 * Fill an entry's spec values + per-entry disable lists. Validates values by key
 * type (T15.3), rejects keys/disabled-ids not in the resolved form (400), writes
 * transactionally, and busts the entry's composed page.
 */
export async function putEntrySpecForAdmin(
  entryId: string,
  body: PutEntrySpecBody,
  access: AdminAccess,
): Promise<EntrySpecView> {
  const entry = await loadEntry(entryId, access);
  const form = await resolveEntrySpecForm(entry.id, entry.contentTypeId);
  if (!form) throw new BadRequestError({ messageKey: "spec.no_spec_form_applies_to_this" });

  const assembled = await findAssembledFormByKey(form.key, true);
  if (!assembled) throw new BadRequestError({ messageKey: "spec.no_spec_form_applies_to_this" });

  const activeGroupIds = new Set(assembled.groups.map((g) => g.id));
  const activeKeys: ResolvedSpecKey[] = assembled.groups.flatMap((g) =>
    g.keys.map(toResolvedSpecKey),
  );
  const activeKeyIds = new Set(activeKeys.map((k) => k.id));

  const inputValues = body.values ?? {};
  const disabledGroupIds = body.disabledGroupIds ?? [];
  const disabledKeyIds = body.disabledKeyIds ?? [];

  // Membership: values + disabled ids must belong to the resolved active form.
  for (const keyId of Object.keys(inputValues)) {
    if (!activeKeyIds.has(keyId)) {
      throw new BadRequestError({
        messageKey: "spec.value_key_not_in_form",
        params: { keyId },
      });
    }
  }
  for (const id of disabledGroupIds) {
    if (!activeGroupIds.has(id)) {
      throw new BadRequestError({
        messageKey: "spec.disabled_group_unknown",
        params: { id },
      });
    }
  }
  for (const id of disabledKeyIds) {
    if (!activeKeyIds.has(id)) {
      throw new BadRequestError({
        messageKey: "spec.disabled_key_unknown",
        params: { id },
      });
    }
  }

  // 🔴 The disable lists decide WHICH keys are validated (#869). They used to
  // be nowhere in this expression, and `validateSpecValues` iterates the KEYS
  // rather than the submitted values — so a required key an entry had explicitly
  // turned off was still an error, and the entry was permanently unsavable:
  // storing the disable changed nothing about the next attempt.
  const disabled = specDisableFilter({ disabledGroupIds, disabledKeyIds });
  const offKeyIds = disabled.disabledKeyIdsWithin(assembled.groups);

  // A request that both answers a key and turns it off is contradictory, and the
  // stored state can only hold one of the two. Refused naming the key rather
  // than resolved by precedence: a write that silently drops part of what it was
  // sent is the shape this whole wave is about, and either precedence is a guess
  // about which half the operator meant.
  for (const keyId of Object.keys(inputValues)) {
    if (offKeyIds.has(keyId)) {
      throw new BadRequestError({ messageKey: "spec.value_for_disabled_key", params: { keyId } });
    }
  }

  const resolvedKeys = assembled.groups.flatMap((g) =>
    g.keys.filter((k) => disabled.keyEnabled(g.id, k.id)).map(toResolvedSpecKey),
  );

  // Type-validate the values (422 on any field error) — nothing persists.
  const { values, errors } = validateSpecValues(resolvedKeys, inputValues);
  if (Object.keys(errors).length > 0) {
    throw new ValidationError(errors, { messageKey: "spec.values_invalid" });
  }

  await refusingStale(
    replaceEntrySpecValues({
      entryId,
      specFormId: form.id,
      disabledGroupIds: [...new Set(disabledGroupIds)],
      disabledKeyIds: [...new Set(disabledKeyIds)],
      currentKeyIds: [...activeKeyIds],
      values: Object.entries(values).map(([specKeyId, value]) => ({
        specKeyId,
        value: value as Prisma.InputJsonValue,
      })),
      ...(body.version === undefined
        ? {}
        : { expected: body.version === null ? null : new Date(body.version) }),
    }),
  );
  await bustContentPagesForEntry(entryId);

  return getEntrySpecForAdmin(entryId, access);
}
