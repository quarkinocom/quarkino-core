import { prisma } from "../../database/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";
import type { HelpdeskChatState } from "../../generated/prisma/enums.js";
import {
  HELPDESK_FILES_GROUP,
  HELPDESK_MESSAGE_OWNER_TYPE,
} from "../../services/media/attachments/groups.js";
import { REQUESTER_READER } from "./requester.repository.js";

/**
 * The queries of a conversation's data lifecycle (#182 C12, D-011 §4.8): what
 * an erasure, a purge, the guest backstop, a merge and an organisation's delete
 * read and write. Each is deliberately unscoped: it answers the person, the
 * instance's retention or the organisation being deleted, never an operator.
 * The one exception is a redaction's `detachMessageFiles`, on a message the
 * desk resolved through its own door first; it answers a count and asset ids.
 *
 * A message's files are the kernel's `Attachment` rows (`helpdesk_message`),
 * polymorphic and with no foreign key, so no cascade of the conversation
 * reaches them: every delete here takes them explicitly, and names the assets
 * so the caller can remove the stored objects once the delete has committed.
 */

type Tx = Prisma.TransactionClient;

const FILES = { ownerType: HELPDESK_MESSAGE_OWNER_TYPE, group: HELPDESK_FILES_GROUP } as const;

/**
 * Every upload bound to these conversations, sent or not: its intent is
 * `helpdesk_message:<conversationId>:<upload>` (`attachments.service.ts`), or
 * the conversation's alone for one accepted before #329.
 */
function uploadsFor(tx: Tx, conversationIds: readonly string[]): Promise<{ id: string }[]> {
  return tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "assets"
     WHERE "upload_intent" LIKE ${`${HELPDESK_MESSAGE_OWNER_TYPE.replace(/_/g, "\\_")}:%`}
       AND split_part("upload_intent", ':', 2) = ANY(${[...conversationIds]}::text[])`;
}

// ---------------------------------------------------------------------------
// An erasure
// ---------------------------------------------------------------------------

/**
 * The conversations a guest held by this address, with no account: matched
 * case-blind, as a mailbox is, and through the partial index on
 * `lower(requester_email)`. The caller has checked that the account proved it.
 */
export async function guestConversationIdsByAddress(
  client: Tx | typeof prisma,
  email: string,
): Promise<string[]> {
  const rows = await client.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "helpdesk_conversations"
     WHERE "requester_user_id" IS NULL
       AND lower("requester_email") = lower(${email.trim()})`;
  return rows.map((row) => row.id);
}

/**
 * Name the account on a guest's conversations and on what the guest wrote in
 * them, inside the erasure's transaction, so the personal-data map that runs
 * next reaches them as it reaches the account's own. Nothing outside the
 * transaction ever sees them claimed: the map detaches them again before it commits.
 */
export async function claimForErasure(
  tx: Tx,
  conversationIds: readonly string[],
  userId: string,
): Promise<number> {
  if (conversationIds.length === 0) return 0;
  const { count } = await tx.helpdeskConversation.updateMany({
    where: { id: { in: [...conversationIds] }, requesterUserId: null },
    data: { requesterUserId: userId },
  });
  await tx.helpdeskMessage.updateMany({
    where: {
      conversationId: { in: [...conversationIds] },
      authorType: "REQUESTER",
      authorUserId: null,
    },
    data: { authorUserId: userId },
  });
  return count;
}

/** The person's open conversations, as their requester. */
export function openConversationsOfRequester(tx: Tx, userId: string) {
  return tx.helpdeskConversation.findMany({
    where: { requesterUserId: userId, isOpen: true },
    select: { id: true, organizationId: true },
    orderBy: { id: "asc" },
  });
}

/** A conversation's chat sessions that have not ended. */
export function liveSessionsOf(tx: Tx, conversationId: string) {
  return tx.helpdeskChatSession.findMany({
    where: { conversationId, state: { not: "ENDED" } },
    select: { id: true, state: true },
  });
}

/** End one session, as the chat's machine decided (`chat-state.ts`). */
export async function endSession(
  tx: Tx,
  id: string,
  from: HelpdeskChatState,
  data: { endedBy: string; clearAgent: boolean; at: Date },
): Promise<boolean> {
  const { count } = await tx.helpdeskChatSession.updateMany({
    where: { id, state: from },
    data: {
      state: "ENDED",
      endedAt: data.at,
      endedBy: data.endedBy,
      ...(data.clearAgent ? { agentId: null } : {}),
    },
  });
  return count === 1;
}

/**
 * How far the requester has read each of the person's conversations: keyed
 * `requester` and naming nobody, so the map does not find it by the account.
 */
export async function deleteRequesterReadStates(tx: Tx, userId: string): Promise<number> {
  const { count } = await tx.helpdeskReadState.deleteMany({
    where: { readerKey: REQUESTER_READER, conversation: { requesterUserId: userId } },
  });
  return count;
}

/**
 * The shared canned replies an erased operator wrote keep their words, the
 * organisation's, and stop naming them (#182 C11). `created_by_id` is set null
 * by its key only when the user row is deleted, and an erasure keeps the row.
 * Their personal replies are the map's, by `owner_user_id`.
 */
export async function forgetCannedReplyAuthor(tx: Tx, userId: string): Promise<number> {
  const { count } = await tx.helpdeskCannedReply.updateMany({
    where: { createdById: userId },
    data: { createdById: null },
  });
  return count;
}

/**
 * Take the files off what the person wrote as the requester, and name their
 * assets: the rows go in the caller's transaction, and the stored objects once
 * it has committed.
 */
export async function detachRequesterFiles(tx: Tx, userId: string): Promise<string[]> {
  const messages = await tx.helpdeskMessage.findMany({
    where: { authorUserId: userId, authorType: "REQUESTER" },
    select: { id: true },
  });
  return detachFilesOfMessages(
    tx,
    messages.map((message) => message.id),
  );
}

async function detachFilesOfMessages(tx: Tx, messageIds: readonly string[]): Promise<string[]> {
  if (messageIds.length === 0) return [];
  const where = { ...FILES, ownerId: { in: [...messageIds] } };
  const rows = await tx.attachment.findMany({ where, select: { assetId: true } });
  await tx.attachment.deleteMany({ where });
  return [...new Set(rows.map((row) => row.assetId))];
}

/**
 * Take the files off one message, as its redaction does (D-011 §4.5): every
 * row, a file never listed (infected, or a failed scan) included, in the
 * caller's transaction. Answers how many rows went and their assets, which the
 * caller removes once the transaction has committed, as a purge does.
 */
export async function detachMessageFiles(
  tx: Tx,
  messageId: string,
): Promise<{ count: number; assetIds: string[] }> {
  const where = { ...FILES, ownerId: messageId };
  const rows = await tx.attachment.findMany({ where, select: { assetId: true } });
  if (rows.length === 0) return { count: 0, assetIds: [] };
  const { count } = await tx.attachment.deleteMany({ where });
  return { count, assetIds: [...new Set(rows.map((row) => row.assetId))] };
}

/** The widget visitors linked to the account. */
export async function visitorIdsOfUser(tx: Tx, userId: string): Promise<string[]> {
  const rows = await tx.helpdeskVisitor.findMany({ where: { userId }, select: { id: true } });
  return rows.map((row) => row.id);
}

/**
 * Revoke a visitor: its token hash becomes one of a value nobody holds, so the
 * browser that kept the old token reads nothing again. The column is NOT NULL
 * and unique, so it is replaced rather than nulled.
 */
export function revokeVisitor(tx: Tx, id: string, tokenHash: string, at: Date) {
  return tx.helpdeskVisitor.update({ where: { id }, data: { tokenHash, revokedAt: at } });
}

// ---------------------------------------------------------------------------
// A purge (the retention window, and the guest backstop)
// ---------------------------------------------------------------------------

/** One batch of conversations closed before the cutoff: `purgeWhere`'s rows, `closedAt < cutoff`. */
export async function closedConversationIds(cutoff: Date, take: number): Promise<string[]> {
  const rows = await prisma.helpdeskConversation.findMany({
    where: { closedAt: { lt: cutoff } },
    select: { id: true },
    orderBy: { id: "asc" },
    take,
  });
  return rows.map((row) => row.id);
}

/** Which purge is deleting, and so what "still due" means when its transaction reads the rows again. */
export type PurgeRule =
  { kind: "closed"; cutoff: Date } | { kind: "backstop"; cutoff: Date; noticedBefore: Date };

/**
 * Delete these conversations with their files' rows, in one transaction, and
 * name the files' assets: those filed under the conversations' messages, and
 * those uploaded for them and never sent. The messages, the ticket, the
 * sessions, the read states, the participants and the guest links go by the
 * foreign keys' cascade. The rows are read again under a lock inside the
 * transaction, by the purge's own rule: a conversation reopened, answered or
 * written to since the batch was read is spared.
 */
export async function deleteConversationsWithFiles(
  ids: readonly string[],
  rule: PurgeRule,
): Promise<{ deleted: BackstopRow[]; assetIds: string[] }> {
  if (ids.length === 0) return { deleted: [], assetIds: [] };
  return prisma.$transaction(async (tx) => {
    const list = Prisma.join([...ids]);
    const due =
      rule.kind === "closed"
        ? await tx.$queryRaw<BackstopRow[]>`
            SELECT "id", "organization_id" AS "organizationId" FROM "helpdesk_conversations"
             WHERE "id" IN (${list}) AND "closed_at" < ${rule.cutoff}
             FOR UPDATE`
        : await tx.$queryRaw<BackstopRow[]>`
            SELECT "id", "organization_id" AS "organizationId" FROM "helpdesk_conversations"
             WHERE "id" IN (${list}) AND ${DUE(rule.cutoff, rule.noticedBefore)}
             FOR UPDATE`;
    const deleted = due.map((row) => row.id);
    if (deleted.length === 0) return { deleted: [], assetIds: [] };
    const messages = await tx.helpdeskMessage.findMany({
      where: { conversationId: { in: deleted } },
      select: { id: true },
    });
    const filed = await detachFilesOfMessages(
      tx,
      messages.map((message) => message.id),
    );
    const unsent = await uploadsFor(tx, deleted);
    await tx.helpdeskConversation.deleteMany({ where: { id: { in: deleted } } });
    return {
      deleted: due,
      assetIds: [...new Set([...filed, ...unsent.map((asset) => asset.id)])],
    };
  });
}

/** What the backstop reads of a conversation. */
export interface BackstopRow {
  id: string;
  organizationId: string;
}

/**
 * The guest backstop's candidates: open and a guest's (no account), answered
 * or not. Its clock is the last public message, the requester's or an agent's
 * (`last_message_at`), or the opening where there is none: an answer restarts
 * it, and only a close moves the conversation to the `closed_at` clock. An
 * answered conversation nobody closes would otherwise keep a guest's data for ever.
 */
const BACKSTOP = Prisma.sql`"is_open" AND "requester_user_id" IS NULL`;
const CLOCK = Prisma.sql`COALESCE("last_message_at", "created_at")`;

/** A candidate still owed a notice: its clock is before `dueBefore`, and no notice was given since it. */
const OWED = (dueBefore: Date) => Prisma.sql`${BACKSTOP} AND ${CLOCK} < ${dueBefore}
  AND ("backstop_noticed_at" IS NULL OR "backstop_noticed_at" < ${CLOCK})`;

/**
 * A candidate the purge may take: its clock is before the cutoff, and it was
 * noticed after its last message and at least the notice period ago. A public
 * message since the notice, the requester's or an agent's, or a close takes it
 * out of this set. One
 * fragment, read by the batch and again under the purge's lock.
 */
const DUE = (cutoff: Date, noticedBefore: Date) => Prisma.sql`${BACKSTOP} AND ${CLOCK} < ${cutoff}
  AND "backstop_noticed_at" IS NOT NULL
  AND "backstop_noticed_at" >= ${CLOCK}
  AND "backstop_noticed_at" <= ${noticedBefore}`;

/** The backstop's candidates still owed a notice, by id after `afterId`. */
export function backstopUnnoticed(dueBefore: Date, take: number, afterId: string | null = null) {
  const after = afterId ? Prisma.sql`AND "id" > ${afterId}` : Prisma.empty;
  return prisma.$queryRaw<BackstopRow[]>`
    SELECT "id", "organization_id" AS "organizationId" FROM "helpdesk_conversations"
     WHERE ${OWED(dueBefore)} ${after}
     ORDER BY "id" LIMIT ${take}`;
}

/** Stamp the notice, only where it is still owed, and answer the rows stamped. */
export async function stampBackstopNotice(
  ids: readonly string[],
  dueBefore: Date,
  at: Date,
): Promise<BackstopRow[]> {
  if (ids.length === 0) return [];
  return prisma.$queryRaw<BackstopRow[]>`
    UPDATE "helpdesk_conversations" SET "backstop_noticed_at" = ${at}
     WHERE "id" IN (${Prisma.join([...ids])}) AND ${OWED(dueBefore)}
     RETURNING "id", "organization_id" AS "organizationId"`;
}

/** The backstop's candidates the purge may take. */
export function backstopDue(cutoff: Date, noticedBefore: Date, take: number) {
  return prisma.$queryRaw<BackstopRow[]>`
    SELECT "id", "organization_id" AS "organizationId" FROM "helpdesk_conversations"
     WHERE ${DUE(cutoff, noticedBefore)}
     ORDER BY "id" LIMIT ${take}`;
}

// ---------------------------------------------------------------------------
// A merge of two accounts
// ---------------------------------------------------------------------------

/**
 * What the absorbed account wrote as the requester moves to the survivor; what
 * it wrote as an operator stays with it, as the act of the person who did it.
 */
export async function moveRequesterMessages(
  tx: Tx,
  fromUserId: string,
  intoUserId: string,
): Promise<number> {
  const { count } = await tx.helpdeskMessage.updateMany({
    where: { authorUserId: fromUserId, authorType: "REQUESTER" },
    data: { authorUserId: intoUserId },
  });
  return count;
}

// ---------------------------------------------------------------------------
// An organisation's delete
// ---------------------------------------------------------------------------

/** A stored file of the helpdesk's, as the delete removes it. */
export interface HelpdeskStoredFile {
  id: string;
  storageKey: string;
  storageTarget: string | null;
  checksum: string;
  variants: Prisma.JsonValue;
  mimeType: string;
  sizeBytes: number;
}

/**
 * The organisation's helpdesk files: the assets filed under its messages, and
 * those uploaded for its conversations and never sent.
 */
export async function helpdeskFilesOfOrganization(
  tx: Tx,
  organizationId: string,
): Promise<HelpdeskStoredFile[]> {
  const messages = await tx.helpdeskMessage.findMany({
    where: { conversation: { organizationId } },
    select: { id: true },
  });
  const filed = messages.length
    ? await tx.attachment.findMany({
        where: {
          ...FILES,
          ownerId: { in: messages.map((message) => message.id) },
          asset: { organizationId },
        },
        select: { assetId: true },
      })
    : [];
  return tx.asset.findMany({
    where: {
      organizationId,
      OR: [
        { id: { in: [...new Set(filed.map((row) => row.assetId))] } },
        { uploadIntent: { startsWith: `${HELPDESK_MESSAGE_OWNER_TYPE}:` } },
      ],
    },
    select: {
      id: true,
      storageKey: true,
      storageTarget: true,
      checksum: true,
      variants: true,
      mimeType: true,
      sizeBytes: true,
    },
  });
}

/** Delete those assets' rows (their `Attachment` rows go with them, by cascade). */
export async function deleteAssetRows(tx: Tx, ids: readonly string[]): Promise<number> {
  if (ids.length === 0) return 0;
  const { count } = await tx.asset.deleteMany({ where: { id: { in: [...ids] } } });
  return count;
}

/** Whether another asset, outside this set, holds the same bytes in one of these locations. */
export function bytesSharedOutside(
  tx: Tx,
  file: HelpdeskStoredFile,
  excluded: readonly string[],
  locations: readonly (string | null)[],
) {
  return tx.asset.count({
    where: {
      checksum: file.checksum,
      id: { notIn: [...excluded] },
      OR: locations.map((target) => ({ storageTarget: target })),
    },
  });
}
