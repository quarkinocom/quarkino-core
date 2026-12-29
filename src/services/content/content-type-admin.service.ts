import { refusingStale, versionRead } from "../../utils/stale-write.js";
import {
  attachFieldAtFreePosition,
  updateAttachedField,
  countContentTypeDependents,
  createContentType,
  deleteContentType,
  detachField,
  findContentTypeById,
  findContentTypeByKey,
  listContentTypes,
  listContentTypesPage,
  reorderFields,
  updateContentTypeKeepingSale,
  type ContentTypeWithFields,
} from "../../repositories/content/content-type.repository.js";
import {
  countTypeEntriesHoldingField,
  findContentFieldById,
} from "../../repositories/content/content-field.repository.js";
import { findFormByKey } from "../../repositories/spec/spec.repository.js";
import { findInstanceFormBySlug } from "../organization/instance-references.js";
import { assertUploadPolicyExists } from "../media/policy-resolution.js";
import { toContentTypeDTO } from "./mappers.js";
import { resolveFields } from "./entry-mappers.js";
import { cardFieldRefusal } from "./card-fields.js";
import { assertConditionsResolvable, parseFieldCondition } from "../fields/visibility.js";
import { assertFieldPermissionsGrantable } from "../fields/permission.js";
import { assertComputationsValid, computationInputs, parseComputation } from "../fields/compute.js";
import { toRegistryKey } from "../fields/legacy.js";
import { loadEntityTranslations } from "../i18n/translation-store.js";
import { getDefaultLocale } from "../i18n/locale-settings.js";
import { resolveField } from "../../i18n/translatable.js";
import { bustSaleRulesCache } from "../../lib/cache/sale-rules-cache.js";
import { bustPageDependency } from "./content-page.service.js";
import {
  normalizeContentTypeConfig,
  normalizeSaleConfig,
  readContentTypeConfig,
  type ContentTypeConfig,
  type SaleTypeConfig,
} from "../../models/content/content-relations.config.js";
import { isDeepStrictEqual } from "node:util";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import { throwMergedValidation } from "../../utils/validation-merge.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type { ContentTypeKind } from "../../generated/prisma/enums.js";
import type {
  AttachFieldBody,
  UpdateAttachedFieldBody,
  ContentTypeDTO,
  CreateContentTypeBody,
  UpdateContentTypeBody,
} from "../../models/content/content-admin.types.js";
import { pageMeta } from "../../utils/pagination.js";
import { contentTypeListContract } from "../../models/content/content-admin.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import { listDateContext } from "../settings/report-settings.js";
import { assertSpeaksForTheInstance, type OrgReach } from "../authz/org-reach.js";

/**
 * A content type is the instance's, so only the instance creates or changes it
 * (#1449, the rule of #1448).
 *
 * It has no organisation: every organisation's entries are of the same types,
 * and a type's fields, their order, its sale rules and its layout decide how
 * every one of them is written, validated and composed. So creating one,
 * editing it and attaching, reordering or detaching its fields asks what the
 * instance's other shared rows ask: acting in the root organisation, or
 * holding the permission with `:all_orgs`. A tenant's operator holding
 * `content_types.edit` used to reshape every organisation's entries.
 */
export const TYPES_ARE_THE_INSTANCES = "content.types_are_the_instances";

/** A light row for list views — the heavy `fields` array is omitted here. */
export interface ContentTypeListItem {
  id: string;
  key: string;
  name: string;
  kind: ContentTypeKind;
  description: string | null;
  isRoutable: boolean;
  isActive: boolean;
}

export async function listContentTypeDefs(
  kind?: ContentTypeKind,
  locale = "en",
  query: ListQueryInput = {},
) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = contentTypeListContract.resolve(query, dateContext);
  const { rows, total } = await listContentTypesPage(kind, {
    filter: where,
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  // Localize the display `name` for the admin's panel locale in one batched
  // load (M28 T28.8); `key` is canonical and never translated.
  const [bundle, defaultLocale] = await Promise.all([
    loadEntityTranslations(
      "contentType",
      rows.map((t) => t.id),
    ),
    getDefaultLocale(),
  ]);
  return {
    contentTypes: rows.map((t) => ({
      id: t.id,
      key: t.key,
      name: resolveField(t.name, bundle.get(t.id) ?? {}, "name", locale, defaultLocale),
      kind: t.kind,
      description: t.description,
      isRoutable: t.isRoutable,
      isActive: t.isActive,
    })),
    ...pageMeta(total, page),
  };
}

export async function getContentType(id: string): Promise<ContentTypeDTO> {
  const type = await findContentTypeById(id);
  if (!type) {
    throw new NotFoundError({ messageKey: "content.type_not_found" });
  }
  return toContentTypeDTO(type);
}

export async function createContentTypeDef(
  body: CreateContentTypeBody,
  reach: OrgReach,
): Promise<ContentTypeDTO> {
  assertSpeaksForTheInstance(reach, TYPES_ARE_THE_INSTANCES);
  try {
    const created = await createContentType({
      key: body.key,
      name: body.name,
      kind: body.kind,
      description: body.description ?? null,
      isRoutable: body.isRoutable ?? false,
      searchable: body.searchable ?? false,
    });
    return toContentTypeDTO(created);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError({ messageKey: "content.type_key_exists" });
    }
    throw error;
  }
}

/**
 * Take back a type a recipe created (M71 T71.8). Types are not deleted through
 * the admin API, which has no route for it; removing a recipe is the one path,
 * and it refuses a type anything still depends on: an entry, in any
 * organisation and even deleted, or an attached field.
 */
export async function removeContentType(id: string): Promise<void> {
  const type = await findContentTypeById(id);
  if (!type) throw new NotFoundError({ messageKey: "content.type_not_found" });
  const { entries, fields, templates } = await countContentTypeDependents(id);
  if (entries > 0 || fields > 0 || templates > 0) {
    throw new ConflictError({
      messageKey: "content.type_in_use",
      params: { key: type.key, entries, fields, templates },
    });
  }
  if (!(await deleteContentType(id))) {
    throw new NotFoundError({ messageKey: "content.type_not_found" });
  }
  await bustSaleRulesCache(type.key);
}

/**
 * A refusal that names the path inside the request body it failed at (#1099).
 *
 * A `function` declaration and not a `const` arrow on purpose: TypeScript only
 * narrows control flow past a `never`-returning call when the callee's
 * declaration carries the annotation, and a `const` would need the annotation
 * on the VARIABLE, not on the arrow. Written as a const it compiles, and the
 * line after `refuse(...)` is then still checked as reachable — which is how
 * `fromType` would read as possibly-null below.
 */
function refuse(path: string, messageKey: string, params: Record<string, string | number>): never {
  throw new ValidationError({ [path]: messageKey }, { messageKey, params });
}

/**
 * Referential validation for a type's relation `config`: `inheritsFrom.fieldKey`
 * must be a REFERENCE field of THIS type, and every `reverseRelations[].{fromTypeKey,
 * fromFieldKey}` must name a real type and a REFERENCE field on it. Shape is already
 * validated by `normalizeContentTypeConfig`.
 *
 * 🔴 These refusals used to be `BadRequestError`s with no pointer (#1099). The
 * SHAPE half of the same request already answered `422 VALIDATION_FAILED` with
 * `details.fields`, so one endpoint answered a bad config two ways and only one
 * of them told the panel where to put the message. The split was not principled:
 * whether `inheritsFrom.fieldKey` is a string is checked here and whether it
 * names a REFERENCE field is checked there, and to the operator who typed it
 * they are the same mistake in the same box.
 *
 * `ValidationError` for the reason `config-validation.ts` states for the field
 * half: `REQUEST_VALIDATION` is what the AJV handler produces for a SCHEMA
 * failure, and this runs after the schema passed, enforcing a rule AJV cannot
 * express because it depends on rows in the database.
 */
/** The message for each reason a field may not be on a list card. */
async function assertRelationConfigRefs(
  ownType: ContentTypeWithFields,
  config: ContentTypeConfig,
): Promise<void> {
  /*
   * Every offender at once (#1099 AC3), matching the shape half.
   *
   * A referential check is where a plural is most likely: an operator porting a
   * config from another instance mistypes the type key AND the field key on the
   * same relation, and being told about one, fixing it, and resubmitting to be
   * told about the next is the experience #833 set out to end. Each check below
   * is independent — none reads a value an earlier one produced — so collecting
   * them reports faults rather than consequences.
   */
  const failures: ValidationError[] = [];
  const check = async (run: () => void | Promise<void>): Promise<void> => {
    try {
      await run();
    } catch (error) {
      if (!(error instanceof ValidationError)) throw error;
      failures.push(error);
    }
  };
  await check(() => {
    if (config.inheritsFrom) {
      const field = resolveFields(ownType).find((f) => f.key === config.inheritsFrom!.fieldKey);
      if (!field || field.type !== "REFERENCE") {
        refuse("config.inheritsFrom.fieldKey", "content.inherits_from_not_reference", {
          fieldKey: config.inheritsFrom.fieldKey,
        });
      }
    }
  });
  await check(() => {
    if (config.breadcrumbParentField) {
      const field = resolveFields(ownType).find((f) => f.key === config.breadcrumbParentField);
      if (!field || field.type !== "REFERENCE") {
        refuse("config.breadcrumbParentField", "content.breadcrumb_parent_not_reference", {
          fieldKey: config.breadcrumbParentField,
        });
      }
    }
  });
  for (const [index, key] of (config.card?.fields ?? []).entries()) {
    await check(() => {
      const path = `config.card.fields[${index}]`;
      // Each key written out, so the catalogue's placeholder check sees what it binds.
      switch (cardFieldRefusal(ownType, key)) {
        case "unknown":
          refuse(path, "content.card_field_unknown", { fieldKey: key });
          break;
        case "type":
          refuse(path, "content.card_field_type_not_allowed", { fieldKey: key });
          break;
        case "not_public":
          refuse(path, "content.card_field_not_public", { fieldKey: key });
          break;
        case null:
          break;
      }
    });
  }
  await check(async () => {
    if (config.specFormKey) {
      const form = await findFormByKey(config.specFormKey);
      if (!form || !form.isActive) {
        refuse("config.specFormKey", "content.spec_form_key_unknown", { key: config.specFormKey });
      }
    }
  });
  await check(async () => {
    if (config.case?.formSlug) {
      // `"public"` for the reason `assertAlbumLeadForm` gives: a case type's form
      // is rendered to the customer filling the case in. Note that this refusal
      // binds only at CONFIGURATION time — the form can be unpublished the day
      // after, which is why `getCaseFormFields` refuses at read time too (#926).
      // The INSTANCE's form, too (#1112): a content type is instance-wide.
      const form = await findInstanceFormBySlug(config.case.formSlug, "public");
      if (!form) {
        refuse("config.case.formSlug", "content.case_form_slug_unpublished", {
          slug: config.case.formSlug,
        });
      }
    }
  });
  // The UGC attachment context names its upload policy the way every other
  // upload context does (M36 T36.1b AC5), and it must name one that exists.
  // It already threw a `ValidationError`; the path gains the `config.` prefix
  // the rest of this config's pointers carry (#1099 AC2).
  await check(() =>
    assertUploadPolicyExists(config.ugc?.uploadPolicyKey, "config.ugc.uploadPolicyKey"),
  );
  for (const [index, relation] of (config.reverseRelations ?? []).entries()) {
    await check(async () => {
      const fromType = await findContentTypeByKey(relation.fromTypeKey);
      if (!fromType) {
        refuse(
          `config.reverseRelations[${index}].fromTypeKey`,
          "content.reverse_relation_unknown_type",
          { relation: relation.key, type: relation.fromTypeKey },
        );
      }
      const field = resolveFields(fromType).find((f) => f.key === relation.fromFieldKey);
      if (!field || field.type !== "REFERENCE") {
        refuse(
          `config.reverseRelations[${index}].fromFieldKey`,
          "content.reverse_relation_not_reference",
          { relation: relation.key, field: relation.fromFieldKey, type: relation.fromTypeKey },
        );
      }
    });
  }

  // One offender keeps its own sentence; several are merged — the same helper
  // the shape half uses, for the same reason.
  throwMergedValidation(failures);
}

/** The sale rules a type holds now, normalised as a write would be, or none. */
function storedSaleRules(config: unknown): SaleTypeConfig | undefined {
  const sale = (config as { sale?: unknown } | null)?.sale;
  if (sale === undefined || sale === null) return undefined;
  try {
    return normalizeSaleConfig(sale);
  } catch {
    // A row stored before the shape check: kept as read, never compared equal.
    return sale as SaleTypeConfig;
  }
}

/** `key` and `kind` are immutable after create, so they aren't accepted here. */
export async function editContentTypeDef(
  id: string,
  body: UpdateContentTypeBody,
  reach: OrgReach,
): Promise<ContentTypeDTO> {
  assertSpeaksForTheInstance(reach, TYPES_ARE_THE_INSTANCES);
  const existing = await findContentTypeById(id);
  if (!existing) {
    throw new NotFoundError({ messageKey: "content.type_not_found" });
  }

  // Validate + normalize the relation config (shape then references) before write.
  // The sale rules inside it are written by `PUT /admin/content-types/{key}/sale-rules`
  // alone (F-042), which checks each rule against the panel registry, the
  // caller's capabilities and its ranges, and audits it. Here they may only be
  // sent back as they are, and a config without them keeps them.
  const storedSale = storedSaleRules(existing.config);
  let configWrite: Prisma.InputJsonValue | null | undefined;
  if (body.config !== undefined) {
    const normalized: ContentTypeConfig =
      body.config === null ? {} : normalizeContentTypeConfig(body.config);
    if (body.config !== null) await assertRelationConfigRefs(existing, normalized);
    if (
      normalized.sale !== undefined &&
      !isDeepStrictEqual(normalized.sale, storedSale ?? normalizeSaleConfig({}))
    ) {
      throw new ValidationError(
        { "config.sale": "content.sale_rules_have_their_own_endpoint" },
        { messageKey: "content.sale_rules_have_their_own_endpoint" },
      );
    }
    // The `sale` section is not this endpoint's to write, and is kept as the row
    // holds it at the moment of the write, under a lock (F-177). Leaving it out
    // of what is sent is what lets the repository do that.
    const { sale: _sale, ...withoutSale } = normalized;
    configWrite = withoutSale as unknown as Prisma.InputJsonValue;
    if (body.config === null) configWrite = null;
  }

  const updated = await refusingStale(
    updateContentTypeKeepingSale(
      id,
      {
        name: body.name,
        description: body.description,
        isRoutable: body.isRoutable,
        isActive: body.isActive,
        searchable: body.searchable,
        config: configWrite,
      },
      {
        expected: versionRead(body.version),
        redirectOldAddresses: body.redirectOldAddresses ?? true,
      },
    ),
  );
  // The type's config is the TOP level of the sale-rule chain (M29 T29.3).
  await bustSaleRulesCache(updated.key);
  // …and it decides which SECTIONS a composed page even has — layout, UGC,
  // specs, reverse relations (M46 T46.3b). Turning layout on for a type has to
  // reach the pages of every entry of it, and the entry rows have not changed.
  await bustPageDependency("content_type", updated.id);
  return toContentTypeDTO(updated);
}

export async function attachFieldToType(
  id: string,
  body: AttachFieldBody,
  reach: OrgReach,
): Promise<ContentTypeDTO> {
  assertSpeaksForTheInstance(reach, TYPES_ARE_THE_INSTANCES);
  const type = await findContentTypeById(id);
  if (!type) {
    throw new NotFoundError({ messageKey: "content.type_not_found" });
  }
  const field = await findContentFieldById(body.fieldId);
  if (!field) {
    // Not the type's `config`, but the same defect and the same repair: the
    // operator picked a field and is told the pick is wrong without being told
    // which input holds it. #1099's AC4 rule is keyed on the FILE, so bringing
    // this module under it brings this refusal with it — correctly.
    refuse("fieldId", "content.field_id_unknown", { fieldId: body.fieldId });
  }
  // F-229: a retired definition is not offered by the picker and is not attached
  // by a request that names it either.
  if (!field.isActive) refuse("fieldId", "content.field_inactive", { key: field.key });
  // 🔴 T58.2 AC 5 — the condition is checked against the field list this attach
  // WOULD produce, not the one that exists now, so a field whose condition
  // names the field being attached is accepted and one that names nothing is
  // refused here rather than at render time. A cycle found while validating a
  // record is a request that hangs; found here it is a 422 an operator can act
  // on, at the one moment somebody is looking at the whole list.
  assertConditionsResolvable(
    [
      ...type.fields.map((assignment) => ({
        key: assignment.field.key,
        visibleWhen: parseFieldCondition(assignment.visibleWhen),
      })),
      { key: field.key, visibleWhen: body.visibleWhen ?? null },
    ],
    "visibleWhen",
  );
  // 🔒 T58.3 AC 5 — a field may only name a permission somebody can hold. #691
  // is what the other answer costs: a permission no capability expands to
  // refuses everybody including a super-admin, and the field is then
  // indistinguishable from a broken one.
  assertFieldPermissionsGrantable([
    {
      key: field.key,
      readPermission: body.readPermission ?? null,
      writePermission: body.writePermission ?? null,
    },
  ]);
  // 🔴 T58.5 AC 4 and AC 7 — the derivation is checked against the field list
  // this attach WOULD produce: an input that does not exist, a self-reference, a
  // cycle, and a `sum` over a field whose type is not numeric. All refused when
  // the DEFINITION is written, because a cycle found while saving a record is a
  // request that hangs, and a type error found then is a save that fails for a
  // reason the person saving did not cause and cannot fix.
  assertComputationsValid([
    ...type.fields.map((assignment) => ({
      key: assignment.field.key,
      type: toRegistryKey(assignment.field.type, "content"),
      computed: parseComputation(assignment.computed),
    })),
    {
      key: field.key,
      type: toRegistryKey(field.type, "content"),
      computed: body.computed ?? null,
    },
  ]);
  // 🔴 Read from the POSITIONS, not from the count (#1088).
  //
  // `type.fields.length` is the number of fields, which is the next free
  // position only while the positions are a gapless 0..n-1. A detach leaves a
  // gap — remove the field at 1 of 0,1,2 and the next attach defaults to 2,
  // which is already taken — and an explicit `sortOrder` was written on trust,
  // so a caller could put two fields on one position with no refusal at all.
  //
  // Both halves are the same question, so both get the same answer: the
  // requested position if it is free, otherwise the next one after the last.
  // Not a refusal: attaching a field is an act the operator asked for, and a
  // 409 over an ordinal they cannot see is a wall. The reorder endpoint
  // remains the way to place a field precisely, and it validates a whole
  // permutation, which is the only context in which a position is meaningful.
  // F-345: chosen inside the transaction that inserts, under the lock every
  // writer of this type's positions takes, so two attaches cannot share one.
  try {
    await attachFieldAtFreePosition(id, body.sortOrder, {
      fieldId: body.fieldId,
      // F-229: left unsaid, `required` is what the definition itself says.
      required: body.required ?? field.requiredByDefault,
      labelOverride: body.labelOverride ?? null,
      group: body.group ?? null,
      visibleWhen: body.visibleWhen ?? null,
      readPermission: body.readPermission ?? null,
      writePermission: body.writePermission ?? null,
      computed: body.computed ?? null,
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError({ messageKey: "content.field_already_attached" });
    }
    throw error;
  }
  // Every entry of this type renders a different field list now, so every page
  // composed from one is stale — the same bust `updateContentTypeForAdmin`
  // does, and it was missing on both halves of the attachment pair (found by
  // W8.4's census, the root #935 and #958 share).
  await bustPageDependency("content_type", id);
  return getContentType(id);
}

/**
 * Detach a field from a type, and say what that did to the values (#844).
 *
 * ## Why this reports rather than refuses
 *
 * The operator asked for the removal — unlike the rename in #825, where they
 * asked for a label change and got a schema migration. Refusing an act somebody
 * explicitly requested, on the grounds that it has the consequence it obviously
 * has, is paternalistic; and the values are not destroyed by the detach, they
 * are **unreferenced**, which a re-attach undoes. What was missing was not a
 * guard, it was the sentence: today the behaviour is indistinguishable from
 * nobody having considered it.
 *
 * So the response carries `orphanedValues`: the number of this type's entries
 * still holding a value at the departing field's address. **Scoped to the type**,
 * because a definition is shared and detaching it here changes nothing anywhere
 * else — a count over every entry would report a consequence this act does not
 * have, which is worse than no count at all.
 *
 * ## The other half is a status
 *
 * `detachField` is a `deleteMany`, and a `deleteMany` matching nothing succeeds.
 * So detaching a field that was never attached answered 200 with a content type
 * that does not contain it, indistinguishable from the act working. It is a 404
 * now, and the assignment is looked up before the dependant check rather than
 * inside it.
 */
/**
 * Change a field where it is attached (#349): whether it is required, what it is
 * called here, its group, its condition and its two permissions.
 *
 * It was detach, then attach again: two writes with a type lacking the field
 * between them, the permission to destroy, and no way at all for a field that a
 * condition, a computation or a relation names, because the detach is refused.
 * Only what is sent is written and judged, by the rules the attach asks: a
 * permission of a module since switched off does not stop a new label.
 *
 * The computation is not here: a new formula leaves every stored value the old
 * one's. Nor is the position, which `reorder` writes for the whole list.
 */
export async function updateFieldOnType(
  id: string,
  fieldId: string,
  body: UpdateAttachedFieldBody,
  reach: OrgReach,
): Promise<{ contentType: ContentTypeDTO; fieldKey: string }> {
  assertSpeaksForTheInstance(reach, TYPES_ARE_THE_INSTANCES);
  const type = await findContentTypeById(id);
  if (!type) throw new NotFoundError({ messageKey: "content.type_not_found" });
  const notAttached = () => new NotFoundError({ messageKey: "content.field_not_attached" });
  const attached = type.fields.find((assignment) => assignment.fieldId === fieldId);
  if (!attached) throw notAttached();

  if (body.visibleWhen) {
    const { visibleWhen } = body;
    assertConditionsResolvable(
      type.fields.map((assignment) => ({
        key: assignment.field.key,
        visibleWhen:
          assignment.fieldId === fieldId
            ? visibleWhen
            : parseFieldCondition(assignment.visibleWhen),
      })),
      "visibleWhen",
    );
  }
  assertFieldPermissionsGrantable([
    {
      key: attached.field.key,
      readPermission: body.readPermission ?? null,
      writePermission: body.writePermission ?? null,
    },
  ]);
  if (!(await updateAttachedField(id, fieldId, body))) throw notAttached();
  await bustPageDependency("content_type", id);
  return { contentType: await getContentType(id), fieldKey: attached.field.key };
}

/** What, besides a condition, still reads `fieldKey` on this type (F-344). */
async function placesNamingField(
  type: ContentTypeWithFields,
  fieldKey: string,
  fieldId: string,
): Promise<string[]> {
  const places: string[] = [];
  for (const assignment of type.fields) {
    if (assignment.fieldId === fieldId) continue;
    const computed = parseComputation(assignment.computed);
    if (computed && computationInputs(computed).includes(fieldKey)) {
      places.push(`computed:${assignment.field.key}`);
    }
  }
  const own = readContentTypeConfig(type.config);
  if (own.inheritsFrom?.fieldKey === fieldKey) places.push("config.inheritsFrom");
  if (own.breadcrumbParentField === fieldKey) places.push("config.breadcrumbParentField");
  // Any type's reverse relation can read this one's field.
  for (const other of await listContentTypes()) {
    for (const relation of readContentTypeConfig(other.config).reverseRelations ?? []) {
      if (relation.fromTypeKey === type.key && relation.fromFieldKey === fieldKey) {
        places.push(`reverse:${other.key}/${relation.key}`);
      }
    }
  }
  return places;
}

export async function detachFieldFromType(
  id: string,
  fieldId: string,
  reach: OrgReach,
  /**
   * A recipe taking its own type apart detaches the fields one by one before it
   * removes the type, and the type's relations name those fields until it goes.
   */
  options: { typeIsGoing?: boolean } = {},
): Promise<{ contentType: ContentTypeDTO; orphanedValues: number }> {
  assertSpeaksForTheInstance(reach, TYPES_ARE_THE_INSTANCES);
  const type = await findContentTypeById(id);
  if (!type) {
    throw new NotFoundError({ messageKey: "content.type_not_found" });
  }
  // The other half of AC 5, and the one a write-time guard alone would miss:
  // removing a field is how a condition comes to name a field that does not
  // exist, without anybody editing a condition. Refused rather than silently
  // clearing the dependants — an operator who meant to remove both should say
  // so, and one who did not has just been told what else is in the way.
  const going = type.fields.find((assignment) => assignment.fieldId === fieldId);
  // 🔴 Before the dependant check, not inside it. `going` being undefined used
  // to make the dependant list empty and fall through to a `deleteMany` that
  // matched nothing and succeeded — a 200 describing a type that never held the
  // field, for a request naming a field it never held.
  if (!going) {
    throw new NotFoundError({ messageKey: "content.field_not_attached" });
  }
  const dependants = type.fields
    .filter(
      (assignment) =>
        assignment.fieldId !== fieldId &&
        parseFieldCondition(assignment.visibleWhen)?.field === going.field.key,
    )
    .map((assignment) => assignment.field.key);
  if (dependants.length > 0) {
    throw new ConflictError({
      messageKey: "content.field_controls_another",
      params: { fields: dependants.sort().join(", ") },
    });
  }
  // F-344: conditions are not the only thing that can name a field. A computed
  // input, the type's inheritance and breadcrumb parent, and the reverse
  // relations of any type are left naming nothing by a detach, and nothing
  // notices until a page is rendered.
  const places = options.typeIsGoing ? [] : await placesNamingField(type, going.field.key, fieldId);
  if (places.length > 0) {
    throw new ConflictError({
      messageKey: "content.field_referenced_by_type",
      params: { key: going.field.key, places: places.join(", ") },
    });
  }
  // Counted BEFORE the detach: afterwards the assignment is gone and the key it
  // addressed would have to be remembered from somewhere else.
  const orphanedValues = await countTypeEntriesHoldingField(id, going.field.key);
  await detachField(id, fieldId);
  await bustPageDependency("content_type", id);
  return { contentType: await getContentType(id), orphanedValues };
}

export async function reorderTypeFields(
  id: string,
  fieldIds: string[],
  reach: OrgReach,
): Promise<ContentTypeDTO> {
  assertSpeaksForTheInstance(reach, TYPES_ARE_THE_INSTANCES);
  const type = await findContentTypeById(id);
  if (!type) {
    throw new NotFoundError({ messageKey: "content.type_not_found" });
  }
  await reorderFields(id, fieldIds);
  // A page lays its fields out in the type's order, so this is the bust every
  // other field write makes (#1311).
  await bustPageDependency("content_type", id);
  return getContentType(id);
}
