import { SYSTEM_VIEWER } from "../authz/visibility.js";
import { findContentTypeById } from "../../repositories/content/content-type.repository.js";
import { findEntryById } from "../../repositories/content/entry.repository.js";
import { resolveFields } from "./entry-mappers.js";
import { syncAll, type SyncItem } from "../media/attachments/attachment.service.js";
import type { ContentFieldType } from "../../generated/prisma/enums.js";
import type { ContentTypeWithFields } from "../../repositories/content/content-type.repository.js";
import type { ContentFieldConfig } from "../../models/content/field.types.js";

/**
 * The content mirror (M36 T36.2b).
 *
 * A content entry's media lives in its JSON `data`, and that stays
 * authoritative. This walks it after every write and makes the attachment rows
 * match — the same job `syncEntryReferences` does for REFERENCE fields, written
 * the same way on purpose, because the precedent works and a second shape for
 * one idea is how a codebase acquires two.
 *
 * Reconciled, never patched. A mirror maintained by diffing what changed drifts
 * the first time a diff is computed wrongly, and nothing afterwards compares
 * the two again — so the whole set is recomputed and replaced on every write.
 *
 * Content's since M76 T76.2, beside `syncEntryReferences`: only an entry's
 * writes call it, and it reads the entry and its type. The attachment index it
 * fills stays the kernel's.
 */

/** Field types whose values name an asset. */
const MEDIA_TYPES: ReadonlySet<ContentFieldType> = new Set<ContentFieldType>([
  "IMAGE",
  "VIDEO",
  "GALLERY",
  "ALBUM",
]);

interface MediaField {
  key: string;
  type: ContentFieldType;
  config?: ContentFieldConfig | null;
}

/** A media value is a bare id or `{ assetId, … }`; both shapes are stored today. */
function assetIdOf(raw: unknown): { assetId: string; metadata: Record<string, unknown> } | null {
  if (typeof raw === "string" && raw.trim()) return { assetId: raw.trim(), metadata: {} };
  if (raw && typeof raw === "object") {
    const record = raw as Record<string, unknown>;
    const id = record.assetId;
    if (typeof id === "string" && id.trim()) {
      // Everything hung off the reference — an album item's title, its caption,
      // whatever the item field-set declared (M35 T35.2b) — travels with the
      // attachment rather than being thrown away by the mirror.
      const { assetId: _id, ...metadata } = record;
      return { assetId: id.trim(), metadata };
    }
  }
  return null;
}

/** Collect the media a field holds, in the order the author put it in. */
function collectField(field: MediaField, raw: unknown): SyncItem[] {
  if (raw === null || raw === undefined) return [];
  if (field.type === "GALLERY" || field.type === "ALBUM") {
    if (!Array.isArray(raw)) return [];
    return raw
      .map(assetIdOf)
      .filter((v): v is { assetId: string; metadata: Record<string, unknown> } => v !== null);
  }
  const single = assetIdOf(raw);
  return single ? [single] : [];
}

/** The media field keys a content type declares — the closed set for `entry`. */
export function mediaFieldKeys(type: ContentTypeWithFields): string[] {
  return resolveFields(type)
    .filter((field) => MEDIA_TYPES.has(field.type))
    .map((field) => field.key);
}

/**
 * Rebuild an entry's attachment rows from its current data. Idempotent.
 *
 * Blocks are walked too, because a hero image inside a composition block is as
 * much "this entry's media" as one on the entry itself — and a search thumbnail
 * that could not see it would be the private-JSON problem all over again, one
 * level down.
 */
export async function syncEntryAttachments(entryId: string): Promise<void> {
  const entry = await findEntryById(entryId, { viewer: SYSTEM_VIEWER, includeDeleted: true });
  if (!entry) return;

  const typeCache = new Map<string, ContentTypeWithFields | null>();
  const getType = async (id: string): Promise<ContentTypeWithFields | null> => {
    if (!typeCache.has(id)) typeCache.set(id, await findContentTypeById(id));
    return typeCache.get(id) ?? null;
  };

  const groups = new Map<string, SyncItem[]>();
  const permitted = new Set<string>();

  const walk = (fields: MediaField[], data: unknown, prefix = ""): void => {
    if (!data || typeof data !== "object") return;
    const record = data as Record<string, unknown>;
    for (const field of fields) {
      if (!MEDIA_TYPES.has(field.type)) continue;
      // A block's field is namespaced by the block, so two blocks carrying a
      // `hero` do not collapse into one group.
      const group = `${prefix}${field.key}`;
      permitted.add(group);
      const items = collectField(field, record[field.key]);
      if (items.length === 0) continue;
      groups.set(group, [...(groups.get(group) ?? []), ...items]);
    }
  };

  const entryType = await getType(entry.contentTypeId);
  if (entryType) walk(resolveFields(entryType), entry.data);

  for (const block of entry.blocks) {
    const blockType = await getType(block.blockTypeId);
    if (blockType) walk(resolveFields(blockType), block.data, `block_${block.id}_`);
  }

  await syncAll({ ownerType: "entry", ownerId: entryId }, groups, {
    permittedGroups: [...permitted],
  });
}
