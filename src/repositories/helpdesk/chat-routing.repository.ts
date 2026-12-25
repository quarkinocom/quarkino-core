import { prisma } from "../../database/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";
import type { HelpdeskChatState } from "../../generated/prisma/enums.js";
import { sqlForOrg, whereForOrg } from "../../services/authz/scope.js";

/**
 * What live-chat routing reads and writes (#183 D5, `livechat-technical.md`
 * §4.2, §4.4, §6): a session as routing moves it, an operator's chats and
 * their limit, a team's chat settings, its queue, and the chats left waiting
 * when nobody is there to take them.
 *
 * 🔒 Nothing here answers a reader directly. Every query names the
 * organisation with the id it looks for, so an id from another organisation is
 * one that does not exist. A session is written only under its conversation's
 * row lock, which the caller (the assignment service, or the offline
 * conversion) has taken first: conversation, then operator, then session, the
 * one order every writer here follows.
 */

type Tx = Prisma.TransactionClient;

// --- a session, as routing moves it -------------------------------------------

export interface LiveSession {
  id: string;
  organizationId: string;
  state: HelpdeskChatState;
  agentId: string | null;
  departmentId: string | null;
  firstSeq: number;
  queuedAt: Date;
  acceptedAt: Date | null;
}

const LIVE_SESSION_COLUMNS = Prisma.sql`
  id, organization_id AS "organizationId", state, agent_id AS "agentId",
  department_id AS "departmentId", first_seq AS "firstSeq", queued_at AS "queuedAt",
  accepted_at AS "acceptedAt"`;

/** The conversation's session that has not ended, without a lock: whether there is one to move. */
export async function findLiveSession(tx: Tx, conversationId: string): Promise<LiveSession | null> {
  const rows = await tx.$queryRaw<LiveSession[]>`
    SELECT ${LIVE_SESSION_COLUMNS} FROM helpdesk_chat_sessions
     WHERE conversation_id = ${conversationId} AND state <> 'ENDED'`;
  return rows[0] ?? null;
}

/** The same, its row taken `FOR UPDATE` in `tx`: what the move is decided on. */
export async function lockLiveSession(tx: Tx, conversationId: string): Promise<LiveSession | null> {
  const rows = await tx.$queryRaw<LiveSession[]>`
    SELECT ${LIVE_SESSION_COLUMNS} FROM helpdesk_chat_sessions
     WHERE conversation_id = ${conversationId} AND state <> 'ENDED' FOR UPDATE`;
  return rows[0] ?? null;
}

export interface SessionMove {
  state: HelpdeskChatState;
  agentId?: string | null;
  departmentId?: string | null;
  acceptedAt?: Date;
  endedAt?: Date;
  endedBy?: string;
  lastSeq?: number;
  missed?: boolean;
}

/**
 * Write a session's move, if it is still in the state the caller read. One
 * conditional statement; answers whether it wrote.
 */
export async function moveSession(
  tx: Tx,
  sessionId: string,
  from: HelpdeskChatState,
  data: SessionMove,
): Promise<boolean> {
  const { count } = await tx.helpdeskChatSession.updateMany({
    where: { id: sessionId, state: from },
    data,
  });
  return count === 1;
}

// --- an operator's chats, and their limit ---------------------------------------

/**
 * Hold the operator's chat count in this organisation until `tx` ends (#183
 * D5). The conversation's row lock serialises two moves of ONE chat; two
 * different chats handed to the same operator at once take two different row
 * locks, so without this both would count the same load and both would pass.
 * An advisory lock, because an operator may have no profile row to lock.
 */
export async function lockOperatorChats(
  tx: Tx,
  organizationId: string,
  userId: string,
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`helpdesk-chats:${organizationId}:${userId}`}))`;
}

/** How many ACTIVE chats each of these operators serves in the organisation. */
export async function countActiveChats(
  tx: Tx | undefined,
  organizationId: string,
  userIds: readonly string[],
): Promise<Map<string, number>> {
  const out = new Map(userIds.map((id) => [id, 0]));
  if (userIds.length === 0) return out;
  const rows = await (tx ?? prisma).helpdeskChatSession.groupBy({
    by: ["agentId"],
    where: {
      ...whereForOrg("own_org", organizationId),
      state: "ACTIVE",
      agentId: { in: [...userIds] },
    },
    _count: { _all: true },
  });
  for (const row of rows) if (row.agentId) out.set(row.agentId, row._count._all);
  return out;
}

/** Each operator's own chat limit in the organisation; one with no profile, or no limit set, is absent. */
export async function findOwnChatLimits(
  tx: Tx | undefined,
  organizationId: string,
  userIds: readonly string[],
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (userIds.length === 0) return out;
  const rows = await (tx ?? prisma).helpdeskAgentProfile.findMany({
    where: {
      ...whereForOrg("own_org", organizationId),
      userId: { in: [...userIds] },
      maxConcurrentChats: { not: null },
    },
    select: { userId: true, maxConcurrentChats: true },
  });
  for (const row of rows)
    if (row.maxConcurrentChats !== null) out.set(row.userId, row.maxConcurrentChats);
  return out;
}

/** The operators of the organisation who declared themselves ONLINE there. */
export async function findOnlineOperatorIds(organizationId: string): Promise<string[]> {
  const rows = await prisma.helpdeskAgentProfile.findMany({
    where: { ...whereForOrg("own_org", organizationId), status: "ONLINE" },
    select: { userId: true },
    orderBy: { userId: "asc" },
  });
  return rows.map((row) => row.userId);
}

// --- a team's chat settings ------------------------------------------------------

export interface TeamChatSettings {
  isActive: boolean;
  officeHours: Prisma.JsonValue | null;
  maxQueueLength: number | null;
  maxConcurrentChats: number | null;
}

/** The organisation's team, active or not, with its chat settings; null when it is not the organisation's. */
export async function findTeamChatSettings(
  tx: Tx | undefined,
  organizationId: string,
  departmentId: string,
): Promise<TeamChatSettings | null> {
  const db = tx ?? prisma;
  const team = await db.department.findFirst({
    where: { id: departmentId, ...whereForOrg("own_org", organizationId) },
    select: { isActive: true },
  });
  if (!team) return null;
  const settings = await db.helpdeskDepartmentSettings.findFirst({
    where: { departmentId, ...whereForOrg("own_org", organizationId) },
    select: { officeHours: true, maxQueueLength: true, maxConcurrentChats: true },
  });
  return {
    isActive: team.isActive,
    officeHours: settings?.officeHours ?? null,
    maxQueueLength: settings?.maxQueueLength ?? null,
    maxConcurrentChats: settings?.maxConcurrentChats ?? null,
  };
}

// --- the queue ---------------------------------------------------------------------

export interface QueuedChat {
  /** The conversation's id: what routing hands out. */
  id: string;
  organizationId: string;
  departmentId: string;
  createdAt: Date;
  sessionId: string;
  queuedAt: Date;
}

/**
 * The team's chats waiting for an agent: a QUEUED session on an open
 * conversation nobody owns, the longest waiting first. `only` narrows it to
 * one conversation.
 */
export function findQueuedChats(
  organizationId: string,
  departmentId: string,
  options: { only?: string; limit: number },
): Promise<QueuedChat[]> {
  return prisma.$queryRaw<QueuedChat[]>`
    SELECT c.id, c.organization_id AS "organizationId", c.department_id AS "departmentId",
           c.created_at AS "createdAt", s.id AS "sessionId", s.queued_at AS "queuedAt"
      FROM helpdesk_chat_sessions s
      JOIN helpdesk_conversations c ON c.id = s.conversation_id
     WHERE s.state = 'QUEUED' AND ${sqlForOrg("own_org", organizationId, Prisma.raw("s.organization_id"))}
       AND s.department_id = ${departmentId} AND c.department_id = ${departmentId}
       AND c.is_open AND NOT c.is_spam AND c.assignee_id IS NULL
       AND (${options.only ?? null}::text IS NULL OR c.id = ${options.only ?? null})
     ORDER BY s.queued_at ASC, s.id ASC
     LIMIT ${options.limit}`;
}

/** How many chats wait in the team's queue (no team: the organisation's unrouted chats). */
export async function countQueuedChats(
  organizationId: string,
  departmentId: string | null,
): Promise<number> {
  return prisma.helpdeskChatSession.count({
    where: { ...whereForOrg("own_org", organizationId), state: "QUEUED", departmentId },
  });
}

/** The conversation's session while it waits in a queue; null when it does not wait (or is not the organisation's). */
export function findQueuedSession(
  organizationId: string,
  conversationId: string,
): Promise<{ id: string; departmentId: string | null; queuedAt: Date } | null> {
  return prisma.helpdeskChatSession.findFirst({
    where: { ...whereForOrg("own_org", organizationId), conversationId, state: "QUEUED" },
    select: { id: true, departmentId: true, queuedAt: true },
  });
}

/** How many chats of the same queue have waited longer than this one (the id breaks a tie). */
export function countQueuedAhead(
  organizationId: string,
  departmentId: string | null,
  queuedAt: Date,
  sessionId: string,
): Promise<number> {
  return prisma.helpdeskChatSession.count({
    where: {
      ...whereForOrg("own_org", organizationId),
      state: "QUEUED",
      departmentId,
      OR: [{ queuedAt: { lt: queuedAt } }, { queuedAt, id: { lt: sessionId } }],
    },
  });
}

/**
 * How long, in seconds, each of the queue's last `limit` chats waited before an
 * agent took it, of those queued since `since`, the most recent first.
 */
export async function findRecentWaits(
  organizationId: string,
  departmentId: string | null,
  since: Date,
  limit: number,
): Promise<number[]> {
  const rows = await prisma.helpdeskChatSession.findMany({
    where: {
      ...whereForOrg("own_org", organizationId),
      departmentId,
      queuedAt: { gte: since },
      acceptedAt: { not: null },
    },
    select: { queuedAt: true, acceptedAt: true },
    orderBy: { acceptedAt: "desc" },
    take: limit,
  });
  return rows.map((row) =>
    Math.max(0, (row.acceptedAt!.getTime() - row.queuedAt.getTime()) / 1000),
  );
}

// --- chats nobody is left to take ------------------------------------------------

/**
 * What makes a chat one the offline sweep may convert: QUEUED since before
 * `queuedBefore`, on an open conversation nobody owns and not spam, from a
 * widget whose offline messages are tickets. A visitor who came by a
 * `queued_chat` widget waits for whoever comes back, so the read leaves them
 * out itself (`IS DISTINCT FROM`: a chat that came by no widget is a ticket's,
 * as `offlineOutcomeOf` says).
 */
const WAITING = (queuedBefore: Date) => Prisma.sql`
      FROM helpdesk_chat_sessions s
      JOIN helpdesk_conversations c ON c.id = s.conversation_id
      LEFT JOIN helpdesk_visitors v
             ON v.organization_id = c.organization_id AND v.id = c.requester_visitor_id
      LEFT JOIN helpdesk_widgets w
             ON w.organization_id = v.organization_id AND w.id = v.widget_id
     WHERE s.state = 'QUEUED' AND s.queued_at < ${queuedBefore}
       AND c.is_open AND NOT c.is_spam AND c.assignee_id IS NULL
       AND w.offline_mode IS DISTINCT FROM 'queued_chat'`;

/** A queue (an organisation's team, or its chats with no team) with chats the sweep may convert. */
export interface WaitingQueue {
  organizationId: string;
  departmentId: string | null;
  waiting: number;
}

/**
 * The queues with a chat the offline sweep may convert, in every organisation,
 * and how many each holds: what the sweep asks about, a queue at a time. A
 * queue is a team, so their number is bounded by the teams, not the chats.
 */
export async function findQueuesWaitingSince(queuedBefore: Date): Promise<WaitingQueue[]> {
  const rows = await prisma.$queryRaw<(Omit<WaitingQueue, "waiting"> & { waiting: bigint })[]>`
    SELECT s.organization_id AS "organizationId", s.department_id AS "departmentId",
           count(*) AS waiting
      ${WAITING(queuedBefore)}
     GROUP BY s.organization_id, s.department_id
     ORDER BY s.organization_id, s.department_id NULLS FIRST`;
  return rows.map((row) => ({ ...row, waiting: Number(row.waiting) }));
}

/** The queue's chats the offline sweep may convert, the longest waiting first. */
export async function findQueueChatsWaitingSince(
  queue: { organizationId: string; departmentId: string | null },
  queuedBefore: Date,
  limit: number,
): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ conversationId: string }[]>`
    SELECT s.conversation_id AS "conversationId"
      ${WAITING(queuedBefore)}
       AND ${sqlForOrg("own_org", queue.organizationId, Prisma.raw("s.organization_id"))}
       AND ${queue.departmentId === null ? Prisma.sql`s.department_id IS NULL` : Prisma.sql`s.department_id = ${queue.departmentId}`}
     ORDER BY s.queued_at, s.id
     LIMIT ${limit}`;
  return rows.map((row) => row.conversationId);
}

/** The first message the requester wrote in the session, for the ticket's subject. */
export async function findFirstRequesterText(
  tx: Tx,
  conversationId: string,
  fromSeq: number,
): Promise<string | null> {
  const row = await tx.helpdeskMessage.findFirst({
    where: {
      conversationId,
      seq: { gte: fromSeq },
      authorType: "REQUESTER",
      kind: "TEXT",
      body: { not: null },
    },
    orderBy: { seq: "asc" },
    select: { body: true },
  });
  return row?.body ?? null;
}

/** Whether an agent wrote a public message in the session: a session without one was missed. */
export async function agentAnsweredSince(
  tx: Tx,
  conversationId: string,
  fromSeq: number,
): Promise<boolean> {
  const n = await tx.helpdeskMessage.count({
    where: { conversationId, seq: { gte: fromSeq }, authorType: "AGENT", visibility: "PUBLIC" },
  });
  return n > 0;
}

/** The conversation's last `seq`, read in `tx` after the caller locked its row. */
export async function lastSeqOf(
  tx: Tx,
  organizationId: string,
  conversationId: string,
): Promise<number> {
  const row = await tx.helpdeskConversation.findFirstOrThrow({
    where: { id: conversationId, ...whereForOrg("own_org", organizationId) },
    select: { lastSeq: true },
  });
  return row.lastSeq;
}
