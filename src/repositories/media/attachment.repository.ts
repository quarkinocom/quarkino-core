import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";

/**
 * Attachment persistence (M36 T36.2a).
 *
 * The rows are a DERIVED index of media that is authoritative somewhere else —
 * a content entry's JSON field values, a UGC post's own column. So the write
 * shape here is "replace this group", not "patch a row": a mirror that is
 * patched incrementally drifts, and a mirror that has drifted is worse than no
 * mirror, because everything downstream believes it.
 */

export interface AttachmentInput {
  assetId: string;
  sortOrder: number;
  metadata?: Prisma.InputJsonValue;
}

export interface AttachmentOwner {
  ownerType: string;
  ownerId: string;
}

export function listAttachments(owner: AttachmentOwner, group?: string) {
  return prisma.attachment.findMany({
    where: { ...owner, ...(group === undefined ? {} : { group }) },
    orderBy: [{ group: "asc" }, { sortOrder: "asc" }],
  });
}

/**
 * One group's attachments for MANY owners of one type.
 *
 * The read a LIST mapper needs. Without it every row in a page of claims does
 * its own query for its own evidence, which is the N+1 this codebase keeps
 * writing down rather than discovering in production.
 */
export function listAttachmentsForOwners(ownerType: string, ownerIds: string[], group: string) {
  if (ownerIds.length === 0) return Promise.resolve([]);
  return prisma.attachment.findMany({
    where: { ownerType, ownerId: { in: ownerIds }, group },
    orderBy: [{ ownerId: "asc" }, { sortOrder: "asc" }],
  });
}

/** Every owner that uses this asset — what a deletion has to answer for (T36.2c). */
export function listAttachmentsForAsset(assetId: string) {
  return prisma.attachment.findMany({
    where: { assetId },
    orderBy: [{ ownerType: "asc" }, { ownerId: "asc" }, { group: "asc" }],
  });
}

export function countAttachmentsForAsset(assetId: string) {
  return prisma.attachment.count({ where: { assetId } });
}

/**
 * Replace one group atomically (T36.2b AC2).
 *
 * Delete-then-insert inside ONE transaction. A failure therefore leaves the
 * previous group intact rather than half of it: the alternative — deleting,
 * then inserting, and hoping — is how a gallery becomes empty because the
 * second statement failed.
 */
export function replaceGroup(
  owner: AttachmentOwner,
  group: string,
  items: readonly AttachmentInput[],
) {
  return prisma.$transaction([
    prisma.attachment.deleteMany({ where: { ...owner, group } }),
    prisma.attachment.createMany({
      data: items.map((item) => ({
        ...owner,
        group,
        assetId: item.assetId,
        sortOrder: item.sortOrder,
        metadata: item.metadata ?? {},
      })),
    }),
  ]);
}

/** Replace EVERY group an owner has, in one transaction — the reconciler's write. */
export function replaceAllGroups(
  owner: AttachmentOwner,
  groups: ReadonlyMap<string, readonly AttachmentInput[]>,
) {
  const rows = [...groups.entries()].flatMap(([group, items]) =>
    items.map((item) => ({
      ...owner,
      group,
      assetId: item.assetId,
      sortOrder: item.sortOrder,
      metadata: item.metadata ?? {},
    })),
  );
  return prisma.$transaction([
    prisma.attachment.deleteMany({ where: owner }),
    prisma.attachment.createMany({ data: rows }),
  ]);
}

export function createAttachment(owner: AttachmentOwner, group: string, item: AttachmentInput) {
  return prisma.attachment.create({
    data: {
      ...owner,
      group,
      assetId: item.assetId,
      sortOrder: item.sortOrder,
      metadata: item.metadata ?? {},
    },
  });
}

export function deleteAttachment(owner: AttachmentOwner, group: string, assetId: string) {
  return prisma.attachment.deleteMany({ where: { ...owner, group, assetId } });
}

export function deleteAllAttachments(owner: AttachmentOwner) {
  return prisma.attachment.deleteMany({ where: owner });
}

/** The next free slot in a group, so an appended item does not collide. */
export async function nextSortOrder(owner: AttachmentOwner, group: string): Promise<number> {
  const last = await prisma.attachment.findFirst({
    where: { ...owner, group },
    orderBy: { sortOrder: "desc" },
    select: { sortOrder: true },
  });
  return last ? last.sortOrder + 1 : 0;
}

/**
 * How many attachments of one group hold a value under `memberKey` in their
 * metadata (#1323): what removing that member from the group's field set
 * would leave unreachable.
 */
export async function countAttachmentsHoldingMetadata(
  ownerType: string,
  group: string,
  memberKey: string,
): Promise<number> {
  const rows = await prisma.$queryRaw<{ n: bigint }[]>`
    SELECT COUNT(*)::bigint AS n
    FROM "attachments" a
    WHERE a."owner_type" = ${ownerType}
      AND a."group" = ${group}
      AND a."metadata" ? ${memberKey}
  `;
  return Number(rows[0]?.n ?? 0);
}
