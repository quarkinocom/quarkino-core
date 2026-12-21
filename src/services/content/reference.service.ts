import { SYSTEM_VIEWER } from "../authz/visibility.js";
import { findContentTypeById } from "../../repositories/content/content-type.repository.js";
import {
  findEntryById,
  findEntryInOrganization,
  findPublishedEntryIds,
  findReferencedTitles,
} from "../../repositories/content/entry.repository.js";
import {
  countIncoming,
  listIncomingWithFrom,
  listOutgoing,
  replaceEdgesForEntry,
  type ReferenceEdge,
} from "../../repositories/content/entry-reference.repository.js";
import { resolveFields } from "./entry-mappers.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import type { AdminAccess } from "../authz/admin-access.js";
import type { ContentFieldType } from "../../generated/prisma/enums.js";
import type { ContentTypeWithFields } from "../../repositories/content/content-type.repository.js";
import type { ContentFieldConfig } from "../../models/content/field.types.js";

export interface RefField {
  key: string;
  type: ContentFieldType;
  config?: ContentFieldConfig | null;
}

/** Walks resolved fields + a data object, collecting every REFERENCE target (incl. inside GROUPs). */
function walkRefs(
  fields: RefField[],
  data: Record<string, unknown> | null | undefined,
  out: { fieldKey: string; toEntryId: string }[],
): void {
  if (!data) return;
  for (const f of fields) {
    const raw = data[f.key];
    if (f.type === "REFERENCE") {
      if (typeof raw === "string" && raw) {
        out.push({ fieldKey: f.key, toEntryId: raw });
      }
    } else if (f.type === "GROUP" && Array.isArray(raw)) {
      const subs = (f.config?.subFields ?? []) as RefField[];
      for (const item of raw) {
        if (item && typeof item === "object") {
          const nested: { fieldKey: string; toEntryId: string }[] = [];
          walkRefs(subs, item as Record<string, unknown>, nested);
          for (const n of nested) {
            out.push({ fieldKey: `${f.key}.${n.fieldKey}`, toEntryId: n.toEntryId });
          }
        }
      }
    }
  }
}

/**
 * Reconciles the EntryReference edge set for an entry from its current data —
 * both the entry's own fields and every block in its composition. Called after
 * any write that could change references. Idempotent.
 */
export async function syncEntryReferences(entryId: string): Promise<void> {
  const entry = await findEntryById(entryId, { viewer: SYSTEM_VIEWER, includeDeleted: true });
  if (!entry) return;

  const typeCache = new Map<string, ContentTypeWithFields | null>();
  const getType = async (id: string): Promise<ContentTypeWithFields | null> => {
    if (!typeCache.has(id)) typeCache.set(id, await findContentTypeById(id));
    return typeCache.get(id) ?? null;
  };

  const collected: { fieldKey: string; toEntryId: string }[] = [];

  const entryType = await getType(entry.contentTypeId);
  if (entryType) {
    walkRefs(resolveFields(entryType), entry.data as Record<string, unknown>, collected);
  }
  for (const block of entry.blocks) {
    const blockType = await getType(block.blockTypeId);
    if (blockType) {
      walkRefs(resolveFields(blockType), block.data as Record<string, unknown>, collected);
    }
  }

  const edges: ReferenceEdge[] = collected.map((e, i) => ({
    toEntryId: e.toEntryId,
    fieldKey: e.fieldKey,
    sortOrder: i,
  }));
  await replaceEdgesForEntry(entryId, edges);
}

/**
 * The edge set one field list and one data object imply (M57 T57.4).
 *
 * The PURE half of `syncEntryReferences`, lifted out so a caller that has just
 * written an entry inside its own transaction can reconcile the edges without
 * re-reading it through the global client. What varies between the two callers
 * is where the data came from and which connection writes it; what must NOT
 * vary is the rule for "which references does this data contain", which is
 * `walkRefs` and is now shared rather than restated.
 */
export function referenceEdgesFrom(
  fields: RefField[],
  data: Record<string, unknown> | null | undefined,
): ReferenceEdge[] {
  const collected: { fieldKey: string; toEntryId: string }[] = [];
  walkRefs(fields, data, collected);
  return collected.map((edge, index) => ({
    toEntryId: edge.toEntryId,
    fieldKey: edge.fieldKey,
    sortOrder: index,
  }));
}

/**
 * Publish guard: every entry this one references must itself be published (and
 * not soft-deleted). Throws a 422 listing each offending reference otherwise.
 */
export async function assertReferencesPublishable(entryId: string): Promise<void> {
  const edges = await listOutgoing(entryId);
  const targetIds = [...new Set(edges.map((e) => e.toEntryId))];
  if (targetIds.length === 0) return;

  const published = await findPublishedEntryIds(targetIds);
  const offending = edges.filter((e) => !published.has(e.toEntryId));
  if (offending.length > 0) {
    const titles = await findReferencedTitles(entryId, [
      ...new Set(offending.map((e) => e.toEntryId)),
    ]);
    const byField = new Map<string, Set<string>>();
    for (const e of offending) {
      byField.set(e.fieldKey, (byField.get(e.fieldKey) ?? new Set()).add(e.toEntryId));
    }
    const fields: Record<string, string> = {};
    const fieldParams: Record<string, Record<string, string>> = {};
    for (const [fieldKey, ids] of byField) {
      fields[fieldKey] = "reference.entries_not_published";
      fieldParams[fieldKey] = {
        titles: [...ids].map((id) => titles.get(id) ?? id).join(", "),
        entryIds: [...ids].join(","),
      };
    }
    throw new ValidationError(fields, {
      messageKey: "reference.publish_unpublished_refs",
      fieldParams,
    });
  }
}

/** Blocks a delete while other (live) entries still reference this one. */
export async function assertNoIncomingReferences(entryId: string): Promise<void> {
  const incoming = await countIncoming(entryId);
  if (incoming > 0) {
    throw new ConflictError({
      messageKey: "reference.has_incoming",
      params: { count: incoming, noun: incoming === 1 ? "entry" : "entries" },
    });
  }
}

export interface IncomingReferenceDTO {
  fromEntryId: string;
  fromTitle: string;
  fromSlug: string;
  fromStatus: string;
  fieldKey: string;
}

/**
 * What points AT this entry — the list an operator reads before deleting it.
 *
 * 🔴 The parent resolution is the point of this function's existence, not a
 * formality (#866). `listIncomingWithFrom` is a `findMany` on the edge table
 * keyed by `toEntryId`: an id nobody recognises matches nothing and succeeds,
 * so an unknown, mistyped or already-deleted id answered `200 { references: []
 * }` — "nothing references this", which is the most reassuring possible answer
 * to the most dangerous possible question, on the surface that exists to make
 * deletion safe. Seven sibling reads 404 the same input.
 *
 * `findEntryInOrganization` rather than a bare existence check, because the
 * same omission had a second half: `EntryReference` is declared org-scoped in
 * `scoped-tables.ts`, and nothing here narrowed by the organisation — so
 * another tenant's entry id answered with THEIR referrers' titles and slugs.
 */
export async function getIncomingReferences(
  entryId: string,
  access: AdminAccess,
): Promise<IncomingReferenceDTO[]> {
  const entry = await findEntryInOrganization(entryId, access);
  if (!entry) throw new NotFoundError({ messageKey: "entry.not_found" });
  const rows = await listIncomingWithFrom(entryId);
  return rows.map((r) => ({
    fromEntryId: r.fromEntry.id,
    fromTitle: r.fromEntry.title,
    fromSlug: r.fromEntry.slug,
    fromStatus: r.fromEntry.status,
    fieldKey: r.fieldKey,
  }));
}
