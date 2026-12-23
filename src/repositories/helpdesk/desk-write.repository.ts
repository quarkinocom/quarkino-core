import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type { HelpdeskPriority } from "../../generated/prisma/enums.js";
import { whereForOrg } from "../../services/authz/scope.js";

/**
 * The operator desk's writes (#182 C5b, D-011 §9.1).
 *
 * 🔒 **Every function here acts on a conversation the caller has ALREADY
 * resolved** through `findVisibleConversation` (an operator's request) or was
 * handed by a sweep that owns the decision (routing, C8). None of them looks a
 * conversation up for a reader, so none of them can be the door to one the
 * caller may not see: each takes the id it was given and writes, or locks, that
 * row. `helpdesk-visible-loads.test.ts` names each of them, and holds every
 * handler that reaches one to reaching `findVisibleConversation` too.
 *
 * Writes of the fields an operator edits (assignment, department, tags, spam)
 * raise `version`, the token an `If-Match` names. A message never does, so a
 * read taken before a requester's new message still matches.
 */

type Tx = Prisma.TransactionClient;

/** Long enough for a write queued behind an append on the same conversation's row. */
const DESK_TX = { maxWait: 10_000, timeout: 10_000 } as const;

/** Run `work` in one transaction. */
export function inDeskTransaction<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
  return prisma.$transaction(work, DESK_TX);
}

/** The conversation as a desk write decides on it, read under its row lock. */
export interface LockedDeskConversation {
  id: string;
  organizationId: string;
  assigneeId: string | null;
  departmentId: string | null;
  isOpen: boolean;
  isSpam: boolean;
  tags: string[];
  version: number;
}

/**
 * Take the conversation's row `FOR UPDATE` in `tx` and read what a write
 * decides on, or null when there is none. Every desk write on one conversation
 * queues here, behind the appends that lock the same row.
 */
export async function lockDeskConversation(
  tx: Pick<Tx, "$queryRaw">,
  conversationId: string,
): Promise<LockedDeskConversation | null> {
  const rows = await tx.$queryRaw<LockedDeskConversation[]>`
    SELECT id, organization_id AS "organizationId", assignee_id AS "assigneeId",
           department_id AS "departmentId", is_open AS "isOpen", is_spam AS "isSpam",
           tags, version
      FROM helpdesk_conversations WHERE id = ${conversationId} FOR UPDATE`;
  return rows[0] ?? null;
}

/**
 * Move the conversation's owner and team, if its assignee is still the one the
 * caller expects (`expectAssigneeId`; `null` for "nobody"). One conditional
 * statement: of two claims on one unassigned conversation, the row lock lets
 * the first through and the second finds no row to write. Answers whether this
 * write won.
 */
export async function moveAssignment(
  tx: Tx,
  conversationId: string,
  to: { assigneeId: string | null; departmentId: string | null },
  expectAssigneeId: string | null,
): Promise<boolean> {
  const { count } = await tx.helpdeskConversation.updateMany({
    where: { id: conversationId, assigneeId: expectAssigneeId },
    data: { assigneeId: to.assigneeId, departmentId: to.departmentId, version: { increment: 1 } },
  });
  return count === 1;
}

/** Replace the conversation's tags, if its version is still the one the caller read. */
export async function writeTags(
  conversationId: string,
  tags: readonly string[],
  expectVersion: number,
): Promise<boolean> {
  const { count } = await prisma.helpdeskConversation.updateMany({
    where: { id: conversationId, version: expectVersion },
    data: { tags: [...tags], version: { increment: 1 } },
  });
  return count === 1;
}

/** Add tags and take others away in one statement, for the bulk tag action. */
export async function editTags(
  conversationId: string,
  add: readonly string[],
  remove: readonly string[],
): Promise<void> {
  await prisma.$executeRaw`
    UPDATE helpdesk_conversations
       SET tags = ARRAY(
             SELECT DISTINCT t FROM unnest(tags || ${[...add]}::text[]) AS t
              WHERE t <> ALL(${[...remove]}::text[]) ORDER BY t),
           version = version + 1, updated_at = now()
     WHERE id = ${conversationId}`;
}

/** Mark the conversation spam, or not. */
export async function writeSpam(conversationId: string, isSpam: boolean): Promise<void> {
  await prisma.helpdeskConversation.update({
    where: { id: conversationId },
    data: { isSpam, version: { increment: 1 } },
  });
}

/**
 * Recompute the conversation's `isOpen` from its ticket and its sessions
 * (D-011 §4.2): open while its ticket is not SOLVED or CLOSED, or while a chat
 * session has not ended. A conversation with neither is left as it is: it was
 * opened as it stands, and nothing here says otherwise. `closedAt` is set when
 * it turns closed and cleared when it turns open. Answers the new value.
 */
export async function recomputeConversationOpen(
  tx: Pick<Tx, "$queryRaw">,
  conversationId: string,
): Promise<boolean | null> {
  const rows = await tx.$queryRaw<{ isOpen: boolean }[]>`
    WITH state AS (
      SELECT
        EXISTS (SELECT 1 FROM helpdesk_tickets t WHERE t.conversation_id = ${conversationId}) AS has_ticket,
        EXISTS (SELECT 1 FROM helpdesk_tickets t WHERE t.conversation_id = ${conversationId}
                   AND t.status NOT IN ('SOLVED', 'CLOSED')) AS ticket_open,
        EXISTS (SELECT 1 FROM helpdesk_chat_sessions s WHERE s.conversation_id = ${conversationId}) AS has_session,
        EXISTS (SELECT 1 FROM helpdesk_chat_sessions s WHERE s.conversation_id = ${conversationId}
                   AND s.state <> 'ENDED') AS session_open
    )
    UPDATE helpdesk_conversations c
       SET is_open = (state.ticket_open OR state.session_open),
           closed_at = CASE
             WHEN (state.ticket_open OR state.session_open) THEN NULL
             WHEN c.is_open THEN now()
             ELSE c.closed_at END,
           updated_at = now()
      FROM state
     WHERE c.id = ${conversationId} AND (state.has_ticket OR state.has_session)
    RETURNING c.is_open AS "isOpen"`;
  return rows[0]?.isOpen ?? null;
}

/** What a conversation opened by an operator on a requester's behalf is made of. */
export interface OnBehalfConversationData {
  organizationId: string;
  channel: string;
  /** The operator's `clientMessageId`: a retry finds the conversation it opened. */
  externalThreadId: string;
  requesterUserId: string | null;
  requesterName: string | null;
  requesterEmail: string | null;
  departmentId: string | null;
  createdById: string;
}

/** Insert it. A second one for the same `externalThreadId` throws P2002. */
export function insertOnBehalfConversation(tx: Tx, data: OnBehalfConversationData) {
  return tx.helpdeskConversation.create({ data, select: { id: true } });
}

/** The conversation an operator's earlier request with this key opened, or null. */
export function findOnBehalfConversation(
  organizationId: string,
  channel: string,
  externalThreadId: string,
) {
  return prisma.helpdeskConversation.findUnique({
    where: {
      organizationId_channel_externalThreadId: { organizationId, channel, externalThreadId },
      ...whereForOrg("own_org", organizationId),
    },
    select: { id: true, createdById: true },
  });
}

/** One of the conversation's messages, by both ids: a message of another conversation is none. */
export function findConversationMessage(conversationId: string, messageId: string) {
  return prisma.helpdeskMessage.findFirst({ where: { id: messageId, conversationId } });
}

/**
 * Change a note's body, if it is still one its author may edit: the author's,
 * INTERNAL, TEXT, not redacted, and written after `writtenAfter`. Answers the
 * row as it now stands, or null when the conditions no longer hold.
 */
export async function editNoteBody(
  conversationId: string,
  messageId: string,
  authorUserId: string,
  body: string,
  writtenAfter: Date,
) {
  const { count } = await prisma.helpdeskMessage.updateMany({
    where: {
      id: messageId,
      conversationId,
      authorUserId,
      authorType: "AGENT",
      visibility: "INTERNAL",
      kind: "TEXT",
      redactedAt: null,
      createdAt: { gt: writtenAfter },
    },
    data: { body, editedAt: new Date(), rev: { increment: 1 } },
  });
  return count === 1
    ? prisma.helpdeskMessage.findFirst({ where: { id: messageId, conversationId } })
    : null;
}

/**
 * Redact a message: its body goes, the row and both its sequence numbers stay
 * (D-011 §4.5). Only a TEXT message not already redacted; answers the row, or
 * null when there was nothing to redact. If it was the conversation's last
 * public message, the list's preview of it goes too.
 */
export async function redactMessageBody(
  tx: Tx,
  conversationId: string,
  messageId: string,
  redactedById: string,
) {
  const { count } = await tx.helpdeskMessage.updateMany({
    where: { id: messageId, conversationId, kind: "TEXT", redactedAt: null },
    data: { body: null, redactedAt: new Date(), redactedById, rev: { increment: 1 } },
  });
  if (count !== 1) return null;
  const message = await tx.helpdeskMessage.findFirstOrThrow({
    where: { id: messageId, conversationId },
  });
  if (message.publicSeq !== null) {
    await tx.$executeRaw`
      UPDATE helpdesk_conversations SET last_preview = NULL, updated_at = now()
       WHERE id = ${message.conversationId} AND last_public_seq = ${message.publicSeq}`;
  }
  return message;
}

/** The conversation's followers and the like, with their names. */
export function listParticipants(conversationId: string) {
  return prisma.helpdeskParticipant.findMany({
    where: { conversationId },
    orderBy: { createdAt: "asc" },
    select: {
      userId: true,
      role: true,
      createdAt: true,
      user: { select: { id: true, firstName: true, lastName: true } },
    },
  });
}

/**
 * Follow: idempotent, and a mention or collaborator row already there is kept
 * as it is. True when the row is new.
 */
export async function addParticipant(
  conversationId: string,
  userId: string,
  role: string,
): Promise<boolean> {
  const { count } = await prisma.helpdeskParticipant.createMany({
    data: [{ conversationId, userId, role }],
    skipDuplicates: true,
  });
  return count > 0;
}

/** Unfollow: idempotent. */
export async function removeParticipant(conversationId: string, userId: string): Promise<boolean> {
  const { count } = await prisma.helpdeskParticipant.deleteMany({
    where: { conversationId, userId },
  });
  return count > 0;
}

/** The ticket's `updatedAt`, under its row lock, for an `If-Match`; null when there is none. */
export async function lockTicketVersion(tx: Tx, conversationId: string): Promise<Date | null> {
  const rows = await tx.$queryRaw<{ updatedAt: Date }[]>`
    SELECT updated_at AS "updatedAt" FROM helpdesk_tickets
     WHERE conversation_id = ${conversationId} FOR UPDATE`;
  return rows[0]?.updatedAt ?? null;
}

/** The ticket's own fields an operator edits beside its status. */
export function writeTicketFields(
  tx: Tx,
  conversationId: string,
  data: { subject?: string; priority?: HelpdeskPriority },
) {
  return tx.helpdeskTicket.update({ where: { conversationId }, data });
}

/** The ticket, as the desk answers it. */
export function findDeskTicket(
  conversationId: string,
  client: Pick<Tx, "helpdeskTicket"> = prisma,
) {
  return client.helpdeskTicket.findUnique({
    where: { conversationId },
    select: {
      number: true,
      subject: true,
      status: true,
      priority: true,
      sourceType: true,
      sourceId: true,
      firstResponseAt: true,
      solvedAt: true,
      closedAt: true,
      reopenCount: true,
      createdAt: true,
      updatedAt: true,
    },
  });
}

/** Whether the department is one of the organisation's, and active. */
export async function departmentIsActive(organizationId: string, departmentId: string) {
  const row = await prisma.department.findFirst({
    where: { id: departmentId, ...whereForOrg("own_org", organizationId) },
    select: { isActive: true },
  });
  return row?.isActive ?? false;
}

/** Whether the account exists, for a ticket opened on its behalf. */
export async function accountExists(userId: string): Promise<boolean> {
  return (await prisma.user.count({ where: { id: userId } })) === 1;
}

/** Whether the conversation has a chat session that has not ended. */
export async function hasLiveSession(conversationId: string): Promise<boolean> {
  return (
    (await prisma.helpdeskChatSession.count({
      where: { conversationId, state: { not: "ENDED" } },
    })) > 0
  );
}
