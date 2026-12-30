import type { ContentTypeWithFields } from "../../repositories/content/content-type.repository.js";
import type { EntryWithComposition } from "../../repositories/content/entry.repository.js";
import type { ResolvedContentField } from "../../models/content/field.types.js";
import type { EntryDTO, MachineFieldRef } from "../../models/content/content-entry.types.js";
import { parseConfig } from "./mappers.js";
import { parseFieldCondition } from "../fields/visibility.js";
import { redactUnreadable } from "../fields/permission.js";
import { parseComputation } from "../fields/compute.js";
import { unknownActor, type ActorRef } from "../actor/actor.js";

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * Merges a content type's field definitions with their per-type overrides into
 * the flat shape the validation engine consumes (definition + effective
 * `required` + parsed `config`).
 */
export function resolveFields(type: Pick<ContentTypeWithFields, "fields">): ResolvedContentField[] {
  return type.fields.map((a) => ({
    key: a.field.key,
    label: a.labelOverride ?? a.field.label,
    type: a.field.type,
    required: a.required,
    minLength: a.field.minLength,
    maxLength: a.field.maxLength,
    config: parseConfig(a.field.config),
    // The condition is the ASSIGNMENT's, and it is parsed here rather than
    // trusted: the column is JSON, and a row written before the shape settled
    // — or by hand — must read as "always shown" rather than as a condition
    // nothing can satisfy.
    visibleWhen: parseFieldCondition(a.visibleWhen),
    readPermission: a.readPermission,
    writePermission: a.writePermission,
    fieldSetKey: a.field.fieldSetKey,
    computed: parseComputation(a.computed),
    group: a.group,
  }));
}

/** Nothing is withheld — a system path, or a type where no field names a permission. */
export const NOTHING_WITHHELD: ReadonlySet<string> = new Set<string>();

/**
 * An entry's data with the caller's withheld fields removed, for the reads
 * that send data without a whole entry: the effective view (F-047) and a past
 * version (F-048). The read gate stays here, beside `toEntryDTO`, so every
 * entry response is redacted in one module.
 */
export function redactEntryData(
  data: Record<string, unknown>,
  withheld: ReadonlySet<string>,
): Record<string, unknown> {
  return redactUnreadable(data, withheld);
}

export function toEntryDTO(
  entry: EntryWithComposition,
  /**
   * The page's resolved authors (#545).
   *
   * REQUIRED, not optional. An optional map would let a caller forget and get a
   * tombstone where a name belongs — wrong, and silently so. Required means the
   * compiler names every call site, which is how the organisation column was
   * threaded in M33 for the same reason.
   */
  actors: ReadonlyMap<string, ActorRef>,
  /**
   * 🔒 The field keys this reader may not see (M58 T58.3 AC 1, #192).
   *
   * REQUIRED, for the reason the actor map is: an optional set would let a
   * caller forget, and a forgotten read check is a disclosure that looks
   * exactly like a correct response. `NOTHING_WITHHELD` is the explicit way to
   * say "this path serves everything", and it has to be typed out.
   *
   * This is the ONE place the read direction is enforced. A field named here is
   * REMOVED from `data` — not nulled, not replaced with a marker — because both
   * of those still say the field exists, and a null also says it is empty.
   */
  withheld: ReadonlySet<string>,
  /** Its address on the site (`entryAddressesFor`), or null. Required, so that no answer forgets it. */
  path: string | null,
  /**
   * The fields a machine wrote (M45 T45.2d).
   *
   * Optional where the actor map is required, and the difference is real: an
   * absent author would render a tombstone where a name belongs, which is wrong
   * and silent. An absent marker list renders as "nothing is machine-written",
   * which is what an entry that has never been translated actually is — and
   * every path that CAN have markers passes them.
   */
  machineFields?: readonly MachineFieldRef[],
): EntryDTO {
  return {
    id: entry.id,
    contentTypeId: entry.contentTypeId,
    title: entry.title,
    slug: entry.slug,
    urlEncode: entry.urlEncode,
    parentId: entry.parentId,
    path,
    translationGroupId: entry.translationGroupId,
    locale: entry.locale,
    status: entry.status,
    data: redactUnreadable(asRecord(entry.data), withheld),
    seo: entry.seo == null ? null : asRecord(entry.seo),
    sortOrder: entry.sortOrder,
    visibleToRoleIds: entry.visibleToRoleIds,
    isTemplate: entry.isTemplate,
    publishedAt: entry.publishedAt ? entry.publishedAt.toISOString() : null,
    deletedAt: entry.deletedAt ? entry.deletedAt.toISOString() : null,
    scheduledPublishAt: entry.scheduledPublishAt ? entry.scheduledPublishAt.toISOString() : null,
    scheduledUnpublishAt: entry.scheduledUnpublishAt
      ? entry.scheduledUnpublishAt.toISOString()
      : null,
    pinnedAt: entry.pinnedAt?.toISOString() ?? null,
    pinnedOrder: entry.pinnedOrder,
    pinnedUntil: entry.pinnedUntil?.toISOString() ?? null,
    authorId: entry.authorId,
    author: entry.authorId ? (actors.get(entry.authorId) ?? unknownActor(entry.authorId)) : null,
    machineFields: machineFields ? [...machineFields] : [],
    duplicatedFromEntryId: entry.duplicatedFromEntryId,
    duplicatedBy: entry.duplicatedByUserId
      ? (actors.get(entry.duplicatedByUserId) ?? unknownActor(entry.duplicatedByUserId))
      : null,
    blocks: entry.blocks.map((b) => ({
      id: b.id,
      blockTypeId: b.blockTypeId,
      sortOrder: b.sortOrder,
      // M63 T63.3 AC 7 — the admin composition shows scheduled and gated blocks
      // WITH their state. An editor who cannot see the block they scheduled
      // cannot edit it, and the public path is the one that hides things.
      requiresEntitlement: b.requiresEntitlement,
      visibleFrom: b.visibleFrom ? b.visibleFrom.toISOString() : null,
      visibleUntil: b.visibleUntil ? b.visibleUntil.toISOString() : null,
      // A composition block's fields are its BLOCK TYPE's, not this entry's, so
      // the same set is applied: a key is withheld by NAME, and a block that
      // does not have that key is unaffected. Redacting the blocks too is what
      // stops a restricted field being readable one level down.
      data: redactUnreadable(asRecord(b.data), withheld),
    })),
    references: entry.outgoingRefs.map((r) => ({
      toEntryId: r.toEntryId,
      fieldKey: r.fieldKey,
      sortOrder: r.sortOrder,
    })),
    createdAt: entry.createdAt.toISOString(),
    updatedAt: entry.updatedAt.toISOString(),
    version: entry.updatedAt.toISOString(),
  };
}
