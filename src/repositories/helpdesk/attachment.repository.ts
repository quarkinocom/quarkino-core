import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { whereForOrg } from "../../services/authz/scope.js";
import {
  HELPDESK_FILES_GROUP,
  HELPDESK_MESSAGE_OWNER_TYPE,
} from "../../services/media/attachments/groups.js";

/**
 * The files of helpdesk messages (#182 C6): the kernel's `Attachment` rows
 * whose owner is a `helpdesk_message`, and the assets they name. The rows are
 * written in the transaction that writes the message, so a message and its
 * files land together or not at all.
 */

const OWNER = { ownerType: HELPDESK_MESSAGE_OWNER_TYPE, group: HELPDESK_FILES_GROUP } as const;

/** The assets a message is about to carry, as the attach rule reads them, in the conversation's organisation. */
export function findAttachableAssets(
  tx: Prisma.TransactionClient,
  organizationId: string,
  ids: readonly string[],
) {
  return tx.asset.findMany({
    where: { id: { in: [...ids] }, ...whereForOrg("own_org", organizationId) },
    select: {
      id: true,
      uploadIntent: true,
      uploadIntentUsedAt: true,
      createdById: true,
      scanStatus: true,
    },
  });
}

/**
 * Spend the assets' upload intents, only where still unspent: a second
 * message racing the first for the same file spends nothing, and the count says so.
 */
export async function spendIntents(
  tx: Prisma.TransactionClient,
  ids: readonly string[],
  now: Date,
): Promise<number> {
  const { count } = await tx.asset.updateMany({
    where: { id: { in: [...ids] }, uploadIntentUsedAt: null },
    data: { uploadIntentUsedAt: now },
  });
  return count;
}

/** File the assets under the message, in the order given. */
export async function insertMessageAttachments(
  tx: Prisma.TransactionClient,
  messageId: string,
  ids: readonly string[],
): Promise<void> {
  await tx.attachment.createMany({
    data: ids.map((assetId, sortOrder) => ({ ...OWNER, ownerId: messageId, assetId, sortOrder })),
  });
}

/** The files of these messages, with what a reader is shown of each asset. */
export function findMessageAttachments(messageIds: readonly string[]) {
  if (messageIds.length === 0) return Promise.resolve([]);
  return prisma.attachment.findMany({
    where: { ...OWNER, ownerId: { in: [...messageIds] } },
    orderBy: [{ ownerId: "asc" }, { sortOrder: "asc" }],
    select: {
      ownerId: true,
      asset: {
        select: {
          id: true,
          originalName: true,
          sizeBytes: true,
          mimeType: true,
          scanStatus: true,
        },
      },
    },
  });
}

/**
 * The messages an asset is filed under, with what the door decides on: the
 * message's visibility and kind, and its conversation's organisation and
 * requester. Deliberately unscoped: the door answers a reader the helpdesk
 * already named, and compares the conversation with them.
 */
export async function findMessagesCarryingAsset(assetId: string) {
  const rows = await prisma.attachment.findMany({
    where: { ...OWNER, assetId },
    select: { ownerId: true },
  });
  if (rows.length === 0) return [];
  return prisma.helpdeskMessage.findMany({
    where: { id: { in: rows.map((row) => row.ownerId) } },
    select: {
      visibility: true,
      kind: true,
      conversation: {
        select: { id: true, organizationId: true, requesterUserId: true, requesterVisitorId: true },
      },
    },
  });
}
