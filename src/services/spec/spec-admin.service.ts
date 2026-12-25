import type { Prisma, SpecKeyType } from "../../generated/prisma/client.js";
import {
  countSpecValuesHoldingItemMember,
  countSpecValuesHoldingOption,
  createForm,
  createGroup,
  createKey,
  deleteForm,
  deleteGroup,
  deleteKey,
  findAssembledFormById,
  findFormById,
  findGroupById,
  findKeyById,
  listFormsPage,
  reorderGroups,
  reorderKeys,
  updateForm,
  updateGroup,
  updateKey,
  type SpecFormScalarData,
} from "../../repositories/spec/spec.repository.js";
import {
  toSpecFormDetail,
  toSpecFormSummary,
  toSpecGroupDTO,
  toSpecKeyDTO,
  readSpecOptions,
  type SpecFormAdminDetail,
  type SpecFormDetail,
  type SpecFormSummary,
  type SpecGroupDTO,
  type SpecKeyDTO,
} from "../../models/spec/spec.mappers.js";
import type { SpecKeyConfig } from "../../models/spec/spec.types.js";
import { refreshSpecForm } from "./spec-refresh.js";
import { bustSaleRulesCache } from "../../lib/cache/sale-rules-cache.js";
import { bustPageDependency } from "../content/content-page.service.js";
import { writeTranslation } from "../i18n/translate.service.js";
import { loadTranslations } from "../../repositories/i18n/translation.repository.js";
import { BadRequestError, ConflictError, NotFoundError } from "../../utils/app-error.js";
import { pageMeta } from "../../utils/pagination.js";
import { specFormListContract } from "../../models/spec/spec.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import {
  MAX_ITEM_DEPTH,
  itemDepthExceeded,
  removedItemFieldPaths,
} from "../fields/capabilities/repeatable.js";
import { assertSurfaceAllows } from "../fields/guard.js";
import { applyFieldSetToConfig } from "../content/field-set.service.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import { listDateContext } from "../settings/report-settings.js";
import { assertSpeaksForTheInstance, type OrgReach } from "../authz/org-reach.js";

/**
 * A spec form, with its groups and keys, has no organisation: one row serves every organisation of the
 * instance, so only the instance changes it (#1448, #1449, F-041). That is
 * acting in the root organisation, or holding the permission with `:all_orgs`.
 */
export const SPEC_FORMS_ARE_THE_INSTANCES = "spec.forms_are_the_instances";

const OPTIONED_TYPES: SpecKeyType[] = ["SELECT", "MULTISELECT"];

async function loadForm(id: string) {
  const form = await findFormById(id);
  if (!form) throw new NotFoundError({ messageKey: "spec.spec_form_not_found" });
  return form;
}

async function loadGroupInForm(formId: string, groupId: string) {
  const group = await findGroupById(groupId);
  if (!group || group.formId !== formId)
    throw new NotFoundError({ messageKey: "spec.spec_group_not_found" });
  return group;
}

async function loadKeyInGroup(groupId: string, keyId: string) {
  const key = await findKeyById(keyId);
  if (!key || key.groupId !== groupId)
    throw new NotFoundError({ messageKey: "spec.spec_key_not_found" });
  return key;
}

/** De-dupe options preserving order. */
function dedupe(options: string[]): string[] {
  return [...new Set(options)];
}

/** Validate a key's config bag against its type; throws {@link BadRequestError}. */
const SUBFIELD_KEY_RE = /^[a-z][a-z0-9_]*$/;

/**
 * A GROUP key's item field-set (M35 T35.2b).
 *
 * The same rules a content group's sub-fields answer to, because they ARE the
 * same capability — lower-snake keys, no duplicates, and the shared nesting
 * cap. Checked at WRITE time: by the time a value arrives the key is stored and
 * whoever declared it has gone.
 */
function assertSubFields(config: SpecKeyConfig): void {
  const subFields = config.subFields;
  if (subFields === undefined) return;
  if (!Array.isArray(subFields) || subFields.length === 0) {
    throw new BadRequestError({ messageKey: "spec.group_requires_subfield" });
  }
  if (itemDepthExceeded(subFields, 1, MAX_ITEM_DEPTH)) {
    throw new BadRequestError({ messageKey: "spec.group_too_deep" });
  }
  const seen = new Set<string>();
  for (const sub of subFields) {
    if (!sub?.key || !SUBFIELD_KEY_RE.test(sub.key)) {
      throw new BadRequestError({
        messageKey: "spec.subfield_key_invalid",
        params: { key: String(sub?.key) },
      });
    }
    if (seen.has(sub.key)) {
      throw new BadRequestError({
        messageKey: "spec.subfield_key_duplicate",
        params: { key: sub.key },
      });
    }
    seen.add(sub.key);
    // A shared vocabulary is only safe behind the allow-list (T35.1d): a spec
    // row must not be able to hold an album because a group can hold anything.
    assertSurfaceAllows("spec", sub.type, "subFields");
  }
}

/**
 * A GROUP key is a shape, and a shape with no members cannot hold an answer
 * (F-363). `assertSubFields` returns early when `subFields` is absent, which is
 * right for every other type and let a GROUP be written bare.
 */
function assertGroupHasMembers(config: unknown): void {
  const members = (config as { subFields?: unknown } | null | undefined)?.subFields;
  if (!Array.isArray(members) || members.length === 0) {
    throw new BadRequestError({ messageKey: "spec.group_requires_subfield" });
  }
}

function assertKeyConfig(config: SpecKeyConfig): void {
  assertSubFields(config);
  if (config.min !== undefined && config.max !== undefined && config.min > config.max) {
    throw new BadRequestError({ messageKey: "spec.config_min_must_be_config_max" });
  }
  if (config.maxLength !== undefined && config.maxLength < 1) {
    throw new BadRequestError({ messageKey: "spec.config_maxlength_must_be_a_positive" });
  }
}

// --- forms -----------------------------------------------------------------

export async function listSpecFormsForAdmin(query: ListQueryInput = {}) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = specFormListContract.resolve(query, dateContext);
  // `SpecForm` is a TEMPLATE and instance-wide (T33.5a); this is a different
  // `listFormsPage` from the one in `form.repository.ts`, which is scoped.
  const { rows, total } = await listFormsPage({
    filter: where,
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  return { forms: rows.map(toSpecFormSummary), ...pageMeta(total, page) };
}

/** A single form with its assembled group→key tree (all, incl. inactive). */
export async function getSpecFormForAdmin(id: string): Promise<SpecFormAdminDetail> {
  const form = await findAssembledFormById(id, false);
  if (!form) throw new NotFoundError({ messageKey: "spec.spec_form_not_found" });
  const detail = toSpecFormDetail(form);
  // The translations written through the three `…/translations/{locale}`
  // routes, read back (#135): one query per entity type, whatever the size of
  // the tree. field → locale → value, the shape of the store. A key's option
  // labels are stored as a JSON string per locale and served as the object
  // they were written as, beside the text fields rather than among them.
  const keyIds = form.groups.flatMap((group) => group.keys.map((key) => key.id));
  const [forms, groups, keys] = await Promise.all([
    loadTranslations("specForm", [form.id]),
    loadTranslations(
      "specGroup",
      form.groups.map((group) => group.id),
    ),
    loadTranslations("specKey", keyIds),
  ]);
  return {
    ...detail,
    translations: forms.get(form.id) ?? {},
    groups: detail.groups.map((group) => ({
      ...group,
      translations: groups.get(group.id) ?? {},
      keys: group.keys.map((key) => {
        const { options, ...text } = keys.get(key.id) ?? {};
        return { ...key, translations: text, optionLabels: parseOptionLabels(options) };
      }),
    })),
  };
}

/** `locale → { option value → label }` from the per-locale JSON strings of the store. */
function parseOptionLabels(
  stored: Record<string, string> | undefined,
): Record<string, Record<string, string>> {
  const labels: Record<string, Record<string, string>> = {};
  for (const [locale, raw] of Object.entries(stored ?? {})) {
    try {
      labels[locale] = JSON.parse(raw) as Record<string, string>;
    } catch {
      // A value that does not parse was not written by the validated seam.
    }
  }
  return labels;
}

export async function createSpecFormForAdmin(
  data: SpecFormScalarData & { key: string; name: string },
  reach: OrgReach,
): Promise<SpecFormSummary> {
  assertSpeaksForTheInstance(reach, SPEC_FORMS_ARE_THE_INSTANCES);
  try {
    return toSpecFormSummary(await createForm(data));
  } catch (error) {
    if (isUniqueViolation(error))
      throw new ConflictError({ messageKey: "spec.a_spec_form_with_that_key" });
    throw error;
  }
}

export async function updateSpecFormForAdmin(
  id: string,
  data: SpecFormScalarData,
  reach: OrgReach,
): Promise<SpecFormSummary> {
  assertSpeaksForTheInstance(reach, SPEC_FORMS_ARE_THE_INSTANCES);
  const form = await loadForm(id);
  const updated = await updateForm(id, data);
  await refreshSpecForm(form.key);
  return toSpecFormSummary(updated);
}

export async function deleteSpecFormForAdmin(id: string, reach: OrgReach): Promise<void> {
  assertSpeaksForTheInstance(reach, SPEC_FORMS_ARE_THE_INSTANCES);
  const form = await loadForm(id);
  // cascades groups→keys→values; set-nulls terms/entrySpecs; and (F-360) takes
  // the sheet's key off every type that named it.
  const { clearedTypes } = await deleteForm(id, form.key);
  await refreshSpecForm(form.key);
  for (const type of clearedTypes) {
    await bustPageDependency("content_type", type.id);
    await bustSaleRulesCache(type.key);
  }
}

// --- groups ----------------------------------------------------------------

export interface GroupInput {
  name?: string;
  description?: string | null;
  isActive?: boolean;
}

export async function createSpecGroupForAdmin(
  formId: string,
  input: GroupInput & { name: string },
  reach: OrgReach,
): Promise<SpecGroupDTO> {
  assertSpeaksForTheInstance(reach, SPEC_FORMS_ARE_THE_INSTANCES);
  const form = await loadForm(formId);
  const group = await createGroup(formId, input);
  await refreshSpecForm(form.key);
  return toSpecGroupDTO({ ...group, keys: [] });
}

export async function updateSpecGroupForAdmin(
  formId: string,
  groupId: string,
  input: GroupInput,
  reach: OrgReach,
): Promise<SpecGroupDTO> {
  assertSpeaksForTheInstance(reach, SPEC_FORMS_ARE_THE_INSTANCES);
  const form = await loadForm(formId);
  await loadGroupInForm(formId, groupId);
  await updateGroup(groupId, input);
  await refreshSpecForm(form.key);
  // 🔴 This answered `toSpecGroupDTO({ ...group, keys: [] })` (#912), and
  // `keys` is in `specGroupSchema`'s `required` — so the response did not omit
  // the group's keys, it positively asserted there were none. `{ keys: [] }`
  // is correct in `createSpecGroupForAdmin`, where a group genuinely has none,
  // and was carried into a path where it is a lie. Re-read the assembled form,
  // exactly as `reorderSpecKeysForAdmin` below already does — the sibling that
  // returns this same schema and got it right.
  const fresh = await findAssembledFormById(formId, false);
  const updated = fresh?.groups.find((g) => g.id === groupId);
  if (!updated) throw new NotFoundError({ messageKey: "spec.spec_group_not_found" });
  return toSpecGroupDTO(updated);
}

export async function deleteSpecGroupForAdmin(
  formId: string,
  groupId: string,
  reach: OrgReach,
): Promise<void> {
  assertSpeaksForTheInstance(reach, SPEC_FORMS_ARE_THE_INSTANCES);
  const form = await loadForm(formId);
  await loadGroupInForm(formId, groupId);
  await deleteGroup(groupId); // cascades its keys → values
  await refreshSpecForm(form.key);
}

/** Reorder a form's groups; every id must be a group of THIS form (else 400). */
export async function reorderSpecGroupsForAdmin(
  formId: string,
  orderedIds: string[],
  reach: OrgReach,
): Promise<SpecFormDetail> {
  assertSpeaksForTheInstance(reach, SPEC_FORMS_ARE_THE_INSTANCES);
  const form = await loadForm(formId);
  const detail = await findAssembledFormById(formId, false);
  const owned = new Set(detail?.groups.map((g) => g.id));
  if (orderedIds.some((id) => !owned.has(id))) {
    throw new BadRequestError({ messageKey: "spec.all_ids_must_be_groups_of" });
  }
  await reorderGroups(formId, orderedIds);
  await refreshSpecForm(form.key);
  return getSpecFormForAdmin(formId);
}

// --- keys ------------------------------------------------------------------

export interface KeyInput {
  key?: string;
  label?: string;
  type?: SpecKeyType;
  unit?: string | null;
  options?: string[];
  config?: SpecKeyConfig;
  /** A named shape to take a GROUP key's members from (M58 T58.4, #193). */
  fieldSetKey?: string | null;
  isActive?: boolean;
}

/** Build the scalar write for a key of `type`, validating options/config/unit. */
function buildKeyWrite(
  type: SpecKeyType,
  input: KeyInput,
  isCreate: boolean,
): {
  unit?: string | null;
  options?: Prisma.InputJsonValue;
  config?: Prisma.InputJsonValue;
} {
  const out: {
    unit?: string | null;
    options?: Prisma.InputJsonValue;
    config?: Prisma.InputJsonValue;
  } = {};

  if (input.config !== undefined) {
    assertKeyConfig(input.config);
    out.config = input.config as unknown as Prisma.InputJsonValue;
  }

  // Options are only meaningful for SELECT/MULTISELECT; blanked for other types.
  if (OPTIONED_TYPES.includes(type)) {
    if (input.options !== undefined || isCreate) {
      const options = dedupe(input.options ?? []);
      if (options.length === 0) {
        throw new BadRequestError({ messageKey: "spec.a_select_multiselect_key_requires_at" });
      }
      out.options = options;
    }
  } else if (isCreate) {
    out.options = [];
  } else if (input.options !== undefined) {
    out.options = []; // clearing/ignoring options on a non-optioned key
  }

  // Unit only applies to NUMBER; cleared otherwise.
  if (type === "NUMBER") {
    if (input.unit !== undefined) out.unit = input.unit;
  } else if (isCreate || input.unit !== undefined) {
    out.unit = null;
  }

  return out;
}

export async function createSpecKeyForAdmin(
  formId: string,
  groupId: string,
  input: KeyInput & { key: string; label: string; type: SpecKeyType },
  reach: OrgReach,
): Promise<SpecKeyDTO> {
  assertSpeaksForTheInstance(reach, SPEC_FORMS_ARE_THE_INSTANCES);
  const form = await loadForm(formId);
  await loadGroupInForm(formId, groupId);
  // A spec sheet takes the six simple types and nothing richer (M35 T35.1d).
  assertSurfaceAllows("spec", input.type);
  const write = buildKeyWrite(input.type, input, true);
  // M58 T58.4 — the same set a content GROUP applies, applied here. `spec` is
  // the second surface `group` is accepted on, which is what makes "one shape,
  // two surfaces, identical validation" (AC 1) a claim about this system rather
  // than about a future one. A member type a spec sheet does not take is
  // refused NAMING the member.
  const applied = await applyFieldSetToConfig(
    input.fieldSetKey,
    input.type,
    (write.config as Record<string, unknown> | undefined) ?? null,
    "spec",
  );
  if (applied) write.config = applied as Prisma.InputJsonValue;
  if (input.type === "GROUP") assertGroupHasMembers(write.config);
  try {
    const key = await createKey(groupId, formId, {
      key: input.key,
      label: input.label,
      type: input.type,
      isActive: input.isActive,
      fieldSetKey: input.fieldSetKey ?? null,
      ...write,
    });
    await refreshSpecForm(form.key);
    return toSpecKeyDTO(key);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError({ messageKey: "spec.a_key_with_that_machine_key" });
    }
    throw error;
  }
}

/**
 * A vocabulary may not shrink out from under the values that use it (#902).
 *
 * ## Why this is the sharpest of the family, and the hardest to see
 *
 * `localizeSpecValue` falls back to the RAW value when the label map has no
 * entry for it. That is correct for an option nobody has translated yet, and it
 * is indistinguishable from one that was removed — so a retired option keeps
 * rendering on the **public** spec sheet, spelled exactly as it was stored,
 * looking like a working vocabulary entry.
 *
 * Meanwhile the entry is frozen: `GET /admin/entries/{id}/specs` returns the
 * stored value, and `PUT` of that same body is a 422, because the value is no
 * longer a member of the key's options. **The read returns a body its own write
 * refuses.** An editor who touches anything on that entry cannot save it, and
 * nothing tells them why.
 *
 * ## Refused, and deliberately without a `force`
 *
 * The same answer as a type change in #825, for the same reason: there is no
 * value to migrate TO. Removing an option and clearing the values it held is
 * data loss spelled differently, and for a required key it leaves the entry
 * invalid in a new way. An operator who means to retire an option can clear it
 * from the entries that hold it and then remove it — two visible acts — and the
 * refusal names the count so they know the size of the first one.
 *
 * Adding, reordering and re-labelling are untouched: only the REMOVED set is
 * consulted, so an ordinary vocabulary edit costs one set difference and no
 * queries at all.
 */
async function assertOptionsMayShrink(
  keyId: string,
  before: string[],
  after: string[],
): Promise<void> {
  const remaining = new Set(after);
  const removed = before.filter((option) => !remaining.has(option));
  if (removed.length === 0) return;

  // Only the ones that cost something. Retiring an option nobody chose discards
  // nothing and needs no ceremony.
  const held: string[] = [];
  let total = 0;
  for (const option of removed) {
    const affected = await countSpecValuesHoldingOption(keyId, option);
    if (affected === 0) continue;
    held.push(option);
    total += affected;
  }
  if (held.length === 0) return;
  throw new ConflictError({
    messageKey: "spec.option_has_values",
    params: { options: held.sort().join(", "), count: total },
  });
}

/**
 * Refuse removing a member of a GROUP key's item shape while answers hold it
 * (F-174). Same answer as an option: no `force`, because there is nowhere to
 * move the answer and an operator can clear it first.
 */
async function assertSubFieldsMayShrink(
  keyId: string,
  before: unknown,
  after: unknown,
): Promise<void> {
  const removed = removedItemFieldPaths(
    (before as Record<string, unknown> | null) ?? null,
    (after as Record<string, unknown> | null) ?? null,
  );
  for (const path of removed) {
    const affected = await countSpecValuesHoldingItemMember(keyId, path);
    if (affected === 0) continue;
    throw new ConflictError({
      messageKey: "spec.subfield_has_values",
      params: { field: path.join("."), count: affected },
    });
  }
}

function withoutMembers(config: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!config) return null;
  const { subFields: _subFields, ...rest } = config;
  return rest;
}

export async function updateSpecKeyForAdmin(
  formId: string,
  groupId: string,
  keyId: string,
  input: KeyInput,
  reach: OrgReach,
): Promise<SpecKeyDTO> {
  assertSpeaksForTheInstance(reach, SPEC_FORMS_ARE_THE_INSTANCES);
  const form = await loadForm(formId);
  await loadGroupInForm(formId, groupId);
  const existing = await loadKeyInGroup(groupId, keyId);
  // key + type are immutable; validate options/config/unit against the real type.
  const write = buildKeyWrite(existing.type, input, false);
  if (OPTIONED_TYPES.includes(existing.type) && input.options !== undefined) {
    await assertOptionsMayShrink(
      keyId,
      readSpecOptions(existing.options),
      readSpecOptions(write.options),
    );
  }
  // F-351: naming a set takes its members, as it does on create; `null` leaves
  // the set and keeps the members it had (the content field's rule).
  if (input.fieldSetKey) {
    const applied = await applyFieldSetToConfig(
      input.fieldSetKey,
      existing.type,
      withoutMembers(
        (write.config !== undefined ? write.config : existing.config) as Record<
          string,
          unknown
        > | null,
      ),
      "spec",
    );
    if (applied) write.config = applied as Prisma.InputJsonValue;
  }
  if (existing.type === "GROUP" && write.config !== undefined) {
    assertGroupHasMembers(write.config);
  }
  if (write.config !== undefined) {
    await assertSubFieldsMayShrink(keyId, existing.config, write.config);
  }
  const key = await updateKey(keyId, {
    ...(input.fieldSetKey !== undefined ? { fieldSetKey: input.fieldSetKey } : {}),
    ...(input.label !== undefined ? { label: input.label } : {}),
    ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
    ...write,
  });
  await refreshSpecForm(form.key);
  return toSpecKeyDTO(key);
}

export async function deleteSpecKeyForAdmin(
  formId: string,
  groupId: string,
  keyId: string,
  reach: OrgReach,
): Promise<void> {
  assertSpeaksForTheInstance(reach, SPEC_FORMS_ARE_THE_INSTANCES);
  const form = await loadForm(formId);
  await loadGroupInForm(formId, groupId);
  await loadKeyInGroup(groupId, keyId);
  await deleteKey(keyId); // cascades its SpecValues
  await refreshSpecForm(form.key);
}

/** Reorder a group's keys; every id must be a key of THIS group (else 400). */
export async function reorderSpecKeysForAdmin(
  formId: string,
  groupId: string,
  orderedIds: string[],
  reach: OrgReach,
): Promise<SpecGroupDTO> {
  assertSpeaksForTheInstance(reach, SPEC_FORMS_ARE_THE_INSTANCES);
  const form = await loadForm(formId);
  await loadGroupInForm(formId, groupId);
  const detail = await findAssembledFormById(formId, false);
  const group = detail?.groups.find((g) => g.id === groupId);
  const owned = new Set(group?.keys.map((k) => k.id));
  if (orderedIds.some((id) => !owned.has(id))) {
    throw new BadRequestError({ messageKey: "spec.all_ids_must_be_keys_of" });
  }
  await reorderKeys(groupId, orderedIds);
  await refreshSpecForm(form.key);
  const fresh = await findAssembledFormById(formId, false);
  const updated = fresh?.groups.find((g) => g.id === groupId);
  if (!updated) throw new NotFoundError({ messageKey: "spec.spec_group_not_found" });
  return toSpecGroupDTO(updated);
}

// --- translations (M28 T28.7) ----------------------------------------------
//
// The write-side mechanism for localizing spec templates; the unified admin
// translate UX is layered on in T28.9. Each field goes through the validated
// translate seam (registry allow-list + enabled-locale + shape). Translations
// live in the mapping store, separate from the locale-independent structure
// cache, so no `bustSpecForm` is needed — the localized read is immediate.

export interface SpecFormTranslationInput {
  name?: string;
  description?: string;
}
export interface SpecGroupTranslationInput {
  name?: string;
  description?: string;
}
export interface SpecKeyTranslationInput {
  label?: string;
  unit?: string;
  /** value → localized label; every value must be one of the key's options. */
  options?: Record<string, string>;
}

export async function translateSpecFormForAdmin(
  formId: string,
  locale: string,
  input: SpecFormTranslationInput,
  reach: OrgReach,
): Promise<SpecFormSummary> {
  assertSpeaksForTheInstance(reach, SPEC_FORMS_ARE_THE_INSTANCES);
  const form = await loadForm(formId);
  if (input.name !== undefined) {
    await writeTranslation({
      entityType: "specForm",
      entityId: formId,
      field: "name",
      locale,
      value: input.name,
    });
  }
  if (input.description !== undefined) {
    await writeTranslation({
      entityType: "specForm",
      entityId: formId,
      field: "description",
      locale,
      value: input.description,
    });
  }
  // F-359: the sheet's name is part of a composed page.
  await bustPageDependency("spec_form", form.key);
  return toSpecFormSummary(form);
}

export async function translateSpecGroupForAdmin(
  formId: string,
  groupId: string,
  locale: string,
  input: SpecGroupTranslationInput,
  reach: OrgReach,
): Promise<SpecGroupDTO> {
  assertSpeaksForTheInstance(reach, SPEC_FORMS_ARE_THE_INSTANCES);
  const form = await loadForm(formId);
  await loadGroupInForm(formId, groupId);
  if (input.name !== undefined) {
    await writeTranslation({
      entityType: "specGroup",
      entityId: groupId,
      field: "name",
      locale,
      value: input.name,
    });
  }
  if (input.description !== undefined) {
    await writeTranslation({
      entityType: "specGroup",
      entityId: groupId,
      field: "description",
      locale,
      value: input.description,
    });
  }
  await bustPageDependency("spec_form", form.key);
  // F-608: the section's real keys, as the update answers them. `keys` is a
  // required part of the shape, and `[]` was a statement that there were none.
  const fresh = await findAssembledFormById(formId, false);
  const current = fresh?.groups.find((g) => g.id === groupId);
  if (!current) throw new NotFoundError({ messageKey: "spec.spec_group_not_found" });
  return toSpecGroupDTO(current);
}

export async function translateSpecKeyForAdmin(
  formId: string,
  groupId: string,
  keyId: string,
  locale: string,
  input: SpecKeyTranslationInput,
  reach: OrgReach,
): Promise<SpecKeyDTO> {
  assertSpeaksForTheInstance(reach, SPEC_FORMS_ARE_THE_INSTANCES);
  const form = await loadForm(formId);
  await loadGroupInForm(formId, groupId);
  const key = await loadKeyInGroup(groupId, keyId);

  // F-361: everything is judged BEFORE anything is written. An option label
  // naming a value the key does not have used to be refused after the label and
  // the unit had already been stored, leaving half a translation behind.
  if (input.options !== undefined) {
    // Parity: option labels may only RELABEL existing option values (T28.7 AC4);
    // an unknown value (e.g. a stale key from a since-edited option set) is 400.
    const allowed = new Set(readSpecOptions(key.options));
    for (const value of Object.keys(input.options)) {
      if (!allowed.has(value)) {
        throw new BadRequestError({
          messageKey: "spec.option_label_unknown_value",
          params: { value },
        });
      }
    }
  }

  if (input.label !== undefined) {
    await writeTranslation({
      entityType: "specKey",
      entityId: keyId,
      field: "label",
      locale,
      value: input.label,
    });
  }
  if (input.unit !== undefined) {
    await writeTranslation({
      entityType: "specKey",
      entityId: keyId,
      field: "unit",
      locale,
      value: input.unit,
    });
  }
  if (input.options !== undefined) {
    await writeTranslation({
      entityType: "specKey",
      entityId: keyId,
      field: "options",
      locale,
      value: input.options,
    });
  }
  await bustPageDependency("spec_form", form.key);
  return toSpecKeyDTO(key);
}
