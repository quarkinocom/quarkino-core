import type { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../database/prisma.js";
import {
  countAssignmentsForField,
  countEntriesHoldingField,
  countEntriesHoldingItemField,
  countEntriesHoldingOption,
  createContentField,
  deactivateContentField,
  deleteContentField,
  findContentFieldById,
  followFieldKeyRename,
  listContentFieldsPage,
  listTypeIdsAttachingField,
  renameFieldKeyInEntries,
  updateContentField,
} from "../../repositories/content/content-field.repository.js";
import { migrateFieldValuesInEntries } from "../../repositories/content/content-field.repository.js";
import { widening, type Widening } from "./field-widening.js";
import { assertSurfaceAllows } from "../fields/guard.js";
import { applyFieldSetToConfig } from "./field-set.service.js";
import { assertFieldTargetsExist } from "./field-targets.js";
import { assertRangePossible, validateFieldConfig } from "./config-validation.js";
import { parseConfig, toContentFieldDTO } from "./mappers.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import { assertSpeaksForTheInstance, type OrgReach } from "../authz/org-reach.js";
import { findInstanceFormBySlug } from "../organization/instance-references.js";
import { assertUploadPolicyExists } from "../media/policy-resolution.js";
import type { ContentFieldConfig } from "../../models/content/field.types.js";
import type {
  ContentFieldDTO,
  CreateContentFieldBody,
  UpdateContentFieldBody,
} from "../../models/content/content-admin.types.js";
import { pageMeta } from "../../utils/pagination.js";
import { defaultAscendingListContract, type ListQueryInput } from "../../utils/list-query.js";
import { removedItemFieldPaths } from "../fields/capabilities/repeatable.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import { patchedValue } from "../../utils/patch.js";
import { listDateContext } from "../settings/report-settings.js";
import { bustPageDependency } from "./content-page.service.js";
import { bustSaleRulesCache } from "../../lib/cache/sale-rules-cache.js";
import { findContentTypeById } from "../../repositories/content/content-type.repository.js";
import { bustCatalogFacets } from "../../lib/cache/catalog-facets-cache.js";

function asJson(config: ContentFieldConfig | null): Prisma.InputJsonValue | null {
  return config ? (config as unknown as Prisma.InputJsonValue) : null;
}

/**
 * A lead-gated ALBUM may name a Form (by slug) to capture at the gate; if set, it
 * must reference a real, PUBLISHED form. Structural shape is already checked by
 * `validateFieldConfig`; this is the DB existence check (mirrors `specFormKey`).
 */
async function assertAlbumLeadForm(config: ContentFieldConfig | null): Promise<void> {
  const slug = config?.leadFormSlug;
  if (!slug) return;
  // `"public"` on an admin path, deliberately: the question this asks is not
  // "does this form exist" but "may the surface that will render it see it" —
  // an album's lead form is served to anonymous readers, so a draft is exactly
  // what must be refused here.
  // …and the INSTANCE's (#1112): a field definition is instance-wide, and a
  // slug names exactly one organisation's form.
  const form = await findInstanceFormBySlug(slug, "public");
  if (!form) {
    // Named in the body (`config.leadFormSlug`), so a field error rather than
    // the bare 400 it was — the same rule as every refusal in the pure
    // validator beside it, and W7.14's `docs/api-contract-standards.md` §1.
    throw new ValidationError(
      { "config.leadFormSlug": "content.lead_form_slug_unpublished" },
      { messageKey: "content.lead_form_slug_unpublished", params: { slug } },
    );
  }
}

export async function listContentFieldDefs(includeInactive = false, query: ListQueryInput = {}) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = defaultAscendingListContract.resolve(query, dateContext);
  const { rows, total } = await listContentFieldsPage(includeInactive, {
    filter: where,
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  return { fields: rows.map(toContentFieldDTO), ...pageMeta(total, page) };
}

export async function getContentField(id: string): Promise<ContentFieldDTO> {
  const field = await findContentFieldById(id);
  if (!field) {
    throw new NotFoundError({ messageKey: "content.field_not_found" });
  }
  return toContentFieldDTO(field);
}

/**
 * A field definition is the instance's, so only the instance creates or
 * changes it (#1448, #1449).
 *
 * It has no organisation: every organisation's content types attach the same
 * definitions, and its key and type address the values of every entry that
 * answers it, in every organisation. A widening or a forced rename rewrites
 * those values wherever they are, a retirement takes the field out of
 * everybody's picker, and a creation claims a key no other organisation can
 * then use. So each is instance configuration, and asks what the instance's
 * other shared rows ask: acting in the root organisation, or holding the
 * permission with `:all_orgs`. A tenant's operator holding `content_types.edit`
 * used to change other organisations' entries through it.
 */
const FIELD_DEFINITIONS_ARE_THE_INSTANCES = "content.field_definitions_are_the_instances";

export async function createContentFieldDef(
  body: CreateContentFieldBody,
  reach: OrgReach,
): Promise<ContentFieldDTO> {
  assertSpeaksForTheInstance(reach, FIELD_DEFINITIONS_ARE_THE_INSTANCES);
  // The vocabulary is shared since M35; the allow-list is what keeps it safe
  // (T35.1d). Refused HERE, at write time — by render time the definition is
  // already stored and the operator who saved it has gone.
  assertSurfaceAllows("content", body.type);
  // M58 T58.4 — a named shape is APPLIED into the config here, so every one of
  // the thirty-eight consumers that reads `subFields` is correct unchanged.
  //
  // BEFORE the config validator, not after: a GROUP with no sub-fields is
  // refused, and a definition whose members come from a set has none until the
  // set is applied. Validating first made naming a set impossible — found by
  // the test, and it is the ordering the whole feature rests on.
  const config = validateFieldConfig(
    body.type,
    await applyFieldSetToConfig(
      body.fieldSetKey,
      body.type,
      (body.config ?? null) as Record<string, unknown> | null,
      "content",
    ),
  );
  await assertAlbumLeadForm(config);
  // The named upload policy must exist (M36 T36.1b AC1). Same posture as the
  // lead form above: shape by the pure validator, existence by the service.
  await assertUploadPolicyExists(config?.uploadPolicyKey);
  await assertFieldTargetsExist(config);
  // `minLength`/`maxLength` are COLUMNS, not config, so they never reach the
  // config validator and AJV can only check each one alone (#832). Same defect
  // as `min`/`max`, one layer out.
  assertRangePossible(body.minLength, body.maxLength, "content.field_length_range_impossible", [
    "minLength",
    "maxLength",
  ]);
  try {
    const created = await createContentField({
      key: body.key,
      label: body.label,
      type: body.type,
      placeholder: body.placeholder ?? null,
      helpText: body.helpText ?? null,
      config: asJson(config),
      fieldSetKey: body.fieldSetKey ?? null,
      requiredByDefault: body.requiredByDefault ?? false,
      minLength: body.minLength ?? null,
      maxLength: body.maxLength ?? null,
      isActive: body.isActive ?? true,
    });
    return toContentFieldDTO(created);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError({ messageKey: "content.field_key_exists" });
    }
    throw error;
  }
}

/**
 * Which item fields this change would REMOVE, and how much is stored in them
 * (M35 T35.2c).
 *
 * Both shapes are read, because both are the same capability under two config
 * keys: a GROUP declares `subFields`, an ALBUM or GALLERY declares `itemFields`.
 * A type change that drops the capability altogether removes every one of them.
 */
/** The same config with whatever members it holds removed — see the re-apply above. */
function withoutItemFields(config: ContentFieldConfig | null): Record<string, unknown> | null {
  if (!config) return null;
  const {
    subFields: _subFields,
    itemFields: _itemFields,
    ...rest
  } = config as Record<string, unknown>;
  return rest;
}

/**
 * Refuse a removal that would take stored values with it.
 *
 * Destructive and irreversible — the values go with the declaration, and no
 * version history covers a field nobody declares any more. So it is refused by
 * default, the refusal NAMES how many items are affected so an operator can
 * judge it, and the force path is audited rather than silent.
 */
async function assertItemFieldsRemovable(
  fieldKey: string,
  before: ContentFieldConfig | null,
  after: ContentFieldConfig | null,
  force: boolean,
): Promise<string[]> {
  // F-174: every level, not the first. A member removed from a group nested in
  // a group is as destructive as one removed from the outer item.
  const removed = removedItemFieldPaths(
    before as Record<string, unknown> | null,
    after as Record<string, unknown> | null,
  );
  if (removed.length === 0) return [];

  // Only the ones that actually cost something. Removing a field nobody ever
  // answered discards nothing, so it needs no force and leaves no audit entry —
  // an audit that fires for the harmless case teaches a reader to skim it.
  const destructive: string[] = [];
  for (const path of removed) {
    const affected = await countEntriesHoldingItemField(fieldKey, path);
    if (affected === 0) continue;
    const name = path.join(".");
    if (!force) {
      throw new ConflictError({
        messageKey: "content.item_field_has_values",
        params: { field: name, count: affected },
      });
    }
    destructive.push(name);
  }
  return destructive;
}

/**
 * Refuse an option's removal while entries hold it (F-175).
 *
 * An entry that holds a value its field no longer offers renders it publicly
 * and then cannot be saved: the same lock the spec sheet closed for its own
 * keys (#902). Unlike the spec sheet this one has a `force`, because a content
 * field already carries one for the other destructive edits; the values are
 * RETAINED (the entry keeps what it says) and the forced removal is audited.
 */
async function assertOptionsMayShrink(
  fieldKey: string,
  before: ContentFieldConfig | null,
  after: ContentFieldConfig | null,
  force: boolean,
): Promise<string[]> {
  const valuesOf = (config: ContentFieldConfig | null): string[] | null => {
    const options = (config as { options?: unknown } | null)?.options;
    if (!Array.isArray(options)) return null;
    return options
      .map((o) => (o && typeof o === "object" ? (o as { value?: unknown }).value : undefined))
      .filter((v): v is string => typeof v === "string");
  };
  const was = valuesOf(before);
  const now = valuesOf(after);
  if (!was || !now) return [];
  const remaining = new Set(now);
  const held: string[] = [];
  let total = 0;
  for (const option of was.filter((value) => !remaining.has(value))) {
    const affected = await countEntriesHoldingOption(fieldKey, option);
    if (affected === 0) continue;
    held.push(option);
    total += affected;
  }
  if (held.length === 0) return [];
  if (!force) {
    throw new ConflictError({
      messageKey: "content.option_has_values",
      params: { options: held.sort().join(", "), count: total },
    });
  }
  return held;
}

/**
 * A declaration may not move out from under the values it addresses (#825).
 *
 * An entry's content is one JSON column addressed by this definition's `key`.
 * Renaming the key is a schema migration performed by a text input, and the loss
 * is **delayed by one save**: the rename answers 200, the values sit at an
 * address nothing claims, and the next entry save that carries `data` writes
 * them away. That delay is why it reads as safe in review — nothing is lost at
 * the moment of the act, so nothing in the response can say so.
 *
 * ## Two changes, two different answers, because only one has a safe mechanism
 *
 * **A rename is refused with the count, and `force` migrates.** The values are
 * the same values; only their address moves, and moving them is one statement.
 * So the escape hatch does the right thing rather than the destructive thing —
 * unlike the item-field removal beside it, where `force` means "discard these",
 * because there a declaration is going away and nothing can be moved anywhere.
 *
 * **A type change is refused, and there is no escape.** There is no value the
 * system can write that means "this prose, as a number". `force` would have to
 * either invent one or leave the stored values under a declaration that refuses
 * them — the same delayed loss, chosen on purpose. An operator who needs it can
 * deactivate this field and declare another; that is two visible acts instead of
 * one invisible one.
 *
 * 🔴 That blanket refusal also stops LOSSLESS widenings (TEXT → TEXTAREA,
 * SELECT → MULTISELECT). Deliberate, and filed rather than quietly fixed —
 * **#1089**. The table of which conversions are safe is a product decision of
 * its own, and a table that is wrong in one row corrupts silently in exactly the
 * way this guard exists to prevent; introducing it inside the change whose whole
 * purpose is to stop that would be the wrong order. A refusal is reversible by a
 * person; a wrong widening is reversible by nobody.
 *
 * ## The count is taken under the OLD key, always
 *
 * #827 is the same mistake one layer down: `assertItemFieldsRemovable` was
 * passed `body.key ?? existing.key` — the NEW key — so a rename in the same
 * PATCH made the item-field guard count at an address no entry uses, find zero,
 * and step aside. **A guard that reads the address the data will have cannot see
 * the data it has.**
 */
type DeclarationMove =
  | { renameFrom: string; renameTo: string; widen?: undefined; forced: boolean }
  | { widen: Widening; renameFrom?: undefined };

async function assertDeclarationMayMove(
  existing: { key: string; type: string },
  body: UpdateContentFieldBody,
  tx: Prisma.TransactionClient,
): Promise<DeclarationMove | null> {
  const renaming = body.key !== undefined && body.key !== existing.key;
  const retyping = body.type !== undefined && body.type !== existing.type;
  if (!renaming && !retyping) return null;

  // One count, under the address the values actually have, for both questions.
  // F-173: taken in the transaction that then writes, so the answer and the
  // act are one unit, and an entry saved in between is moved with the rest
  // rather than judged by a number that is already out of date.
  const affected = await countEntriesHoldingField(existing.key, tx);
  if (affected === 0) {
    // Nothing is stored, but a rename still has to carry what POINTS at the key.
    return renaming ? { renameFrom: existing.key, renameTo: body.key!, forced: false } : null;
  }

  if (retyping) {
    // 🔴 A declared widening is allowed; everything else keeps the refusal
    // unchanged (#1089, §6.13 A). The blanket refusal was right about every
    // pair it was written for and wrong about the two it also caught — and the
    // comment above says why the table was deferred rather than guessed: a
    // table wrong in one row corrupts silently in exactly the way this guard
    // exists to prevent. Each row in `LOSSLESS_WIDENINGS` carries the sentence
    // a reviewer checks it against, and the converted values are read back and
    // re-validated afterwards rather than assumed.
    const safe = widening(existing.type, body.type!);
    if (!safe) {
      throw new ConflictError({
        messageKey: "content.field_type_has_values",
        params: { key: existing.key, count: affected },
      });
    }
    // A widening and a rename in one PATCH is refused rather than sequenced.
    // Each is a migration over the same values; doing both means choosing an
    // order, and neither order is obviously right to the person who asked.
    if (renaming) {
      throw new ConflictError({
        messageKey: "content.field_widen_with_rename",
        params: { key: existing.key },
      });
    }
    return { widen: safe };
  }
  if (body.force !== true) {
    throw new ConflictError({
      messageKey: "content.field_key_has_values",
      params: { key: existing.key, count: affected },
    });
  }
  return { renameFrom: existing.key, renameTo: body.key!, forced: true };
}

export async function editContentFieldDef(
  id: string,
  body: UpdateContentFieldBody,
  reach: OrgReach,
  actorId?: string | null,
): Promise<ContentFieldDTO> {
  assertSpeaksForTheInstance(reach, FIELD_DEFINITIONS_ARE_THE_INSTANCES);
  const existing = await findContentFieldById(id);
  if (!existing) {
    throw new NotFoundError({ messageKey: "content.field_not_found" });
  }

  // Re-validate config against the effective type whenever the type or the
  // config changes (a type change must still satisfy that type's config rules).
  const effectiveType = body.type ?? existing.type;
  const effectiveSetKey = body.fieldSetKey !== undefined ? body.fieldSetKey : existing.fieldSetKey;
  // Re-applied whenever the set REFERENCE changes, not only when the config
  // does: naming a set is itself the instruction to take its members. Applied
  // BEFORE validation for the reason the create path gives.
  const applied =
    body.fieldSetKey !== undefined && effectiveSetKey
      ? ((await applyFieldSetToConfig(
          effectiveSetKey,
          effectiveType,
          // Applied to the config WITHOUT its current members, so re-pointing a
          // definition at a different set replaces the shape rather than
          // colliding with the one it already had.
          withoutItemFields(patchedValue(body.config, parseConfig(existing.config))),
          "content",
        )) as ContentFieldConfig | null)
      : undefined;
  const config =
    applied !== undefined
      ? validateFieldConfig(effectiveType, applied)
      : body.config !== undefined || body.type !== undefined
        ? validateFieldConfig(
            effectiveType,
            // `config: null` clears it (#819); `??` read that as "unchanged".
            patchedValue(body.config, parseConfig(existing.config)),
          )
        : undefined;
  if (config !== undefined) {
    await assertAlbumLeadForm(config);
    await assertUploadPolicyExists(config?.uploadPolicyKey);
    await assertFieldTargetsExist(config);
  }
  // The RESULTING range, merged over what is stored — the same posture as the
  // icon choice above (#832). A PATCH that lowers only `maxLength` under a
  // stored `minLength` is exactly the request a check on the payload alone
  // cannot see.
  assertRangePossible(
    body.minLength !== undefined ? body.minLength : existing.minLength,
    body.maxLength !== undefined ? body.maxLength : existing.maxLength,
    "content.field_length_range_impossible",
    ["minLength", "maxLength"],
  );

  const removedItemFields =
    config === undefined
      ? []
      : await assertItemFieldsRemovable(
          // 🔴 `existing.key`, never `body.key ?? existing.key` (#827). The
          // values live at the address they were written to; counting at the
          // address they are ABOUT to have finds zero and waves the removal
          // through, with no refusal and no audit entry.
          existing.key,
          parseConfig(existing.config),
          config,
          body.force === true,
        );

  const removedOptions =
    config === undefined
      ? []
      : await assertOptionsMayShrink(
          existing.key,
          parseConfig(existing.config),
          config,
          body.force === true,
        );

  // Refused before anything is written, and the count is taken under the old
  // address (#825). A forced rename returns what has to move.
  try {
    const { updated, moved, widened, move, retargeted } = await prisma.$transaction(async (tx) => {
      // F-173: judged INSIDE the transaction that writes, not before it.
      const move = await assertDeclarationMayMove(existing, body, tx);
      const row = await updateContentField(
        id,
        {
          key: body.key,
          label: body.label,
          type: body.type,
          placeholder: body.placeholder,
          helpText: body.helpText,
          config: config === undefined ? undefined : asJson(config),
          fieldSetKey: body.fieldSetKey,
          requiredByDefault: body.requiredByDefault,
          minLength: body.minLength,
          maxLength: body.maxLength,
          isActive: body.isActive,
        },
        tx,
      );
      // In the SAME transaction as the definition write: a rename that moved the
      // values and failed to write the declaration, or the reverse, is the state
      // this guard exists to prevent, arrived at from the other side.
      // In the SAME transaction as the definition write, for both migrations:
      // a widening that rewrote the values and failed to write the declaration,
      // or the reverse, is the state this guard exists to prevent arrived at
      // from the other side (#1089 AC6).
      const widened = move?.widen?.migrate
        ? await migrateFieldValuesInEntries(tx, existing.key, move.widen.migrate)
        : null;
      const rows = move?.renameFrom
        ? await renameFieldKeyInEntries(tx, move.renameFrom, move.renameTo)
        : (widened?.entries ?? 0);
      // …and everything that NAMES the key follows it, with the values (F-173).
      const retargeted = move?.renameFrom
        ? await followFieldKeyRename(tx, id, move.renameFrom, move.renameTo)
        : [];
      return { updated: row, moved: rows, widened, move, retargeted };
    });
    if (move?.renameFrom && move.forced) {
      // Only a rename over stored values is audited: without `force` the
      // assertion threw. The count is in the entry because "a rename was forced"
      // says nothing about how much moved.
      await recordAudit({
        actorId,
        action: AuditAction.ContentFieldKeyRenamed,
        targetType: AuditTargetType.ContentField,
        targetId: updated.id,
        metadata: { from: move.renameFrom, to: move.renameTo, entriesMoved: moved, forced: true },
      });
    }
    if (move?.widen) {
      // F-343: a widening rewrites every entry and every saved version that
      // holds a value, and that is as irreversible as a forced rename. One row,
      // with the counts, so "the type was widened" says how much it moved.
      await recordAudit({
        actorId,
        action: AuditAction.ContentFieldWidened,
        targetType: AuditTargetType.ContentField,
        targetId: updated.id,
        metadata: {
          fieldKey: updated.key,
          from: move.widen.from,
          to: move.widen.to,
          entriesMigrated: widened?.entries ?? 0,
          versionsMigrated: widened?.versions ?? 0,
        },
      });
    }
    if (removedItemFields.length > 0) {
      // Only reached with `force`: without it the assertion above threw. The
      // entry is what makes an irreversible act answerable to somebody.
      await recordAudit({
        actorId,
        action: AuditAction.ContentItemFieldRemoved,
        targetType: AuditTargetType.ContentField,
        targetId: updated.id,
        metadata: { fieldKey: updated.key, removed: removedItemFields, forced: true },
      });
    }
    if (removedOptions.length > 0) {
      await recordAudit({
        actorId,
        action: AuditAction.ContentFieldOptionRemoved,
        targetType: AuditTargetType.ContentField,
        targetId: updated.id,
        metadata: { fieldKey: updated.key, removed: removedOptions, forced: true },
      });
    }
    await bustTypesAttaching(updated.id);
    for (const typeId of retargeted) {
      await bustPageDependency("content_type", typeId);
      // A type's config is the top of the sale-rule chain: its cache embeds it.
      const type = await findContentTypeById(typeId);
      if (type) await bustSaleRulesCache(type.key);
    }
    return toContentFieldDTO(updated);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError({ messageKey: "content.field_key_exists" });
    }
    throw error;
  }
}

/**
 * Drop what was composed from a definition that has just changed (#1422).
 *
 * Every page of a type that attaches the field renders its label, its config
 * and the values stored under its key, and a forced rename or a widening
 * rewrites those values in every entry that holds one. The storefront's facet
 * counts read the same three: a facet is a single choice, and widening it to a
 * multiple one changes every bucket. Nothing here called a bust until #1422:
 * the scanner the cache registry reads had attributed the widening's entry
 * writes to its `migrate` parameter, so the rule never saw this function write
 * an entry, and the pages went stale for their TTL (an hour), the counts for
 * theirs (60 s).
 */
async function bustTypesAttaching(fieldId: string): Promise<void> {
  for (const typeId of await listTypeIdsAttachingField(fieldId)) {
    await bustPageDependency("content_type", typeId);
  }
  await bustCatalogFacets();
}

/**
 * Hard-deletes a field only if no content type still attaches it (the DB also
 * enforces this via Restrict). Otherwise the admin should deactivate it, which
 * keeps historical entries intact.
 */
export async function removeContentFieldDef(id: string, reach: OrgReach): Promise<void> {
  assertSpeaksForTheInstance(reach, FIELD_DEFINITIONS_ARE_THE_INSTANCES);
  const existing = await findContentFieldById(id);
  if (!existing) {
    throw new NotFoundError({ messageKey: "content.field_not_found" });
  }
  const inUse = await countAssignmentsForField(id);
  if (inUse > 0) {
    throw new ConflictError({ messageKey: "content.field_in_use" });
  }
  await deleteContentField(id);
}

export async function deactivateContentFieldDef(
  id: string,
  reach: OrgReach,
): Promise<ContentFieldDTO> {
  assertSpeaksForTheInstance(reach, FIELD_DEFINITIONS_ARE_THE_INSTANCES);
  const existing = await findContentFieldById(id);
  if (!existing) {
    throw new NotFoundError({ messageKey: "content.field_not_found" });
  }
  const deactivated = await deactivateContentField(id);
  // F-339: facets and composed pages read `isActive`, so they change with it.
  await bustTypesAttaching(id);
  return toContentFieldDTO(deactivated);
}
