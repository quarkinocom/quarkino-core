import type { Attachment } from "../../../generated/prisma/client.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import {
  createAttachment,
  deleteAllAttachments,
  deleteAttachment,
  listAttachments,
  listAttachmentsForAsset,
  nextSortOrder,
  replaceAllGroups,
  replaceGroup,
  type AttachmentInput,
  type AttachmentOwner,
} from "../../../repositories/media/attachment.repository.js";
import { assetRelationUsages } from "../../../repositories/media/asset.repository.js";
import { assertDeclaredGroup } from "./groups.js";
import { validateAttachmentMetadata } from "./metadata.js";
import { ConflictError } from "../../../utils/app-error.js";
import { isUniqueViolation } from "../../../database/unique-violation.js";

/**
 * The shared operation set for "this record's media" (M36 T36.2b).
 *
 * `attach`, `sync`, `detach`, `detachAll`, `listByGroup` — one set every domain
 * uses instead of six private ways of holding an asset id. Every one of them
 * checks the group against the registry first, because a table whose group
 * column accepts anything is the table the precedent shipped, and its data
 * became unqueryable.
 */

export interface AttachOptions {
  /** For a dynamic owner type, the closed set its content model declares. */
  permittedGroups?: readonly string[];
}

export interface SyncItem {
  assetId: string;
  metadata?: Record<string, unknown>;
}

function asJson(metadata: Record<string, unknown> | undefined): Prisma.InputJsonValue {
  return (metadata ?? {}) as Prisma.InputJsonValue;
}

/**
 * De-duplicate by asset, keeping the FIRST position.
 *
 * The unique index would refuse the second row anyway; doing it here means a
 * gallery that lists the same photo twice is stored once rather than refused
 * outright, which is what the JSON it mirrors already permits. The mirror
 * follows the source, it does not overrule it.
 */
function dedupe(items: readonly SyncItem[]): AttachmentInput[] {
  const seen = new Set<string>();
  const out: AttachmentInput[] = [];
  for (const item of items) {
    if (seen.has(item.assetId)) continue;
    seen.add(item.assetId);
    out.push({ assetId: item.assetId, sortOrder: out.length, metadata: asJson(item.metadata) });
  }
  return out;
}

/**
 * Validate every item's metadata against the group's declared shape, in order
 * (M60 T60.10, #211).
 *
 * Before the write and for the WHOLE list, not per row as it is inserted: a
 * `sync` replaces a group, so a third item that fails must not leave the first
 * two written and the group half-replaced. The shape is read once and reused
 * across the items rather than fetched per row.
 */
async function validatedItems(
  owner: AttachmentOwner,
  group: string,
  items: readonly SyncItem[],
): Promise<SyncItem[]> {
  const out: SyncItem[] = [];
  for (const item of items) {
    out.push({
      assetId: item.assetId,
      metadata: await validateAttachmentMetadata(owner.ownerType, group, item.metadata),
    });
  }
  return out;
}

/** Add one asset to a group, appended after whatever is already there. */
export async function attach(
  owner: AttachmentOwner,
  group: string,
  item: SyncItem,
  options: AttachOptions = {},
): Promise<Attachment> {
  assertDeclaredGroup(owner.ownerType, group, options.permittedGroups);
  const metadata = await validateAttachmentMetadata(owner.ownerType, group, item.metadata);
  const sortOrder = await nextSortOrder(owner, group);
  try {
    return await createAttachment(owner, group, {
      assetId: item.assetId,
      sortOrder,
      metadata: asJson(metadata),
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError({ messageKey: "attachment.duplicate" });
    }
    throw error;
  }
}

/**
 * Replace a whole group with exactly these items, in this order.
 *
 * The operation the reconciler uses, and the reason it is `sync` rather than a
 * patch: the JSON field is authoritative, so the rows must END UP equal to it.
 * Reconciling by diffing what changed is how a mirror drifts — the one write
 * that computed the diff wrongly is never noticed, because nothing ever
 * compares the two again.
 */
export async function sync(
  owner: AttachmentOwner,
  group: string,
  items: readonly SyncItem[],
  options: AttachOptions = {},
): Promise<void> {
  assertDeclaredGroup(owner.ownerType, group, options.permittedGroups);
  await replaceGroup(owner, group, dedupe(await validatedItems(owner, group, items)));
}

/** Replace every group at once — one transaction for a whole record's media. */
export async function syncAll(
  owner: AttachmentOwner,
  groups: ReadonlyMap<string, readonly SyncItem[]>,
  options: AttachOptions = {},
): Promise<void> {
  const prepared = new Map<string, AttachmentInput[]>();
  for (const [group, items] of groups) {
    assertDeclaredGroup(owner.ownerType, group, options.permittedGroups);
    // Every group validated before ANY is written, for the reason `sync`'s own
    // comment gives one scale up: this replaces a whole record's media in one
    // transaction, so a failure in the fourth group must not leave three
    // replaced and one not.
    prepared.set(group, dedupe(await validatedItems(owner, group, items)));
  }
  await replaceAllGroups(owner, prepared);
}

export async function detach(
  owner: AttachmentOwner,
  group: string,
  assetId: string,
): Promise<void> {
  await deleteAttachment(owner, group, assetId);
}

/** Everything this record had. Called when the record itself goes (AC4). */
export async function detachAll(owner: AttachmentOwner): Promise<void> {
  await deleteAllAttachments(owner);
}

export function listByGroup(owner: AttachmentOwner, group: string): Promise<Attachment[]> {
  return listAttachments(owner, group);
}

export function listAll(owner: AttachmentOwner): Promise<Attachment[]> {
  return listAttachments(owner);
}

/** Where an asset is used, as an operator sees it (T36.2c). */
export interface AssetUsage {
  ownerType: string;
  ownerId: string;
  group: string;
  sortOrder: number;
}

export async function usagesOf(assetId: string): Promise<AssetUsage[]> {
  // Two sources, one answer (#935). The attachment index is the general one;
  // five relations on `Asset` are references it does not mirror — a menu icon, a
  // term image, an avatar, a case document, a UGC attachment — and the orphan
  // report has always counted them. Until this, the delete guard did not, so the
  // report said an asset was in use and the delete said it was free.
  const [attachments, relations] = await Promise.all([
    listAttachmentsForAsset(assetId),
    assetRelationUsages(assetId),
  ]);
  const attached = attachments.map((row) => ({
    ownerType: row.ownerType,
    ownerId: row.ownerId,
    group: row.group,
    sortOrder: row.sortOrder,
  }));
  // An entry that holds the asset as an attachment usually names it in its
  // text as well: that is one place, not two (F-407).
  const attachedEntries = new Set(
    attached.filter((u) => u.ownerType === "entry").map((u) => u.ownerId),
  );
  return [
    ...attached,
    ...relations.filter(
      (u) => !(u.ownerType === "entry" && u.group === "body" && attachedEntries.has(u.ownerId)),
    ),
  ];
}

/**
 * How many places would break — the number the refusal names.
 *
 * Read from {@link usagesOf} rather than counted separately, on the property
 * `media-library.test.ts` states in its own words: _two counts from two queries
 * drifting apart is how "it says it is used but shows nothing" happens_. One
 * source cannot drift from itself.
 */
export async function countUsages(assetId: string): Promise<number> {
  return (await usagesOf(assetId)).length;
}
