import { prisma } from "../../database/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";
import type { HelpdeskChatState } from "../../generated/prisma/enums.js";
import { whereForOrg } from "../../services/authz/scope.js";

/**
 * A chat session's life after it was queued (#183 D6, D-011 §4.4,
 * `livechat-technical.md` §4.5–4.6): its end, the idle sweep's reads, a new
 * session on the same conversation, and the moves a transfer makes.
 *
 * ## One lock order
 *
 * Every write here runs in a transaction that has locked the conversation's
 * row first ({@link lockChatConversation}, the row C3's append and C5b's
 * assignment lock), then the session ({@link lockLiveSession}), then (C4's)
 * the ticket. So an end, a transfer, a conversion, a reopen and a message on
 * one conversation queue in one line, and each re-reads under the lock what
 * it decides on. The session writes are conditional on the state that was
 * read (`WHERE state = <from>`) all the same, and the partial unique index
 * "one session not ended per conversation" is the database's backstop.
 */

type Tx = Prisma.TransactionClient;

/** Long enough for a write queued behind an append on the same conversation's row. */
const CHAT_TX = { maxWait: 10_000, timeout: 10_000 } as const;

/** Run `work` in one transaction. */
export function inChatTransaction<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
  return prisma.$transaction(work, CHAT_TX);
}

/** The conversation as a chat's lifecycle decides on it, read under its row lock. */
export interface LockedChatConversation {
  id: string;
  organizationId: string;
  assigneeId: string | null;
  departmentId: string | null;
  isOpen: boolean;
  lastSeq: number;
  lastRequesterMessageAt: Date | null;
  lastAgentMessageAt: Date | null;
  /** Whether it has a ticket (C4): a conversation with one takes no new chat session (D-011 §1). */
  hasTicket: boolean;
}

/**
 * Take the conversation's row `FOR UPDATE` in `tx` and read what a chat's
 * lifecycle decides on, or null when there is none. The caller has resolved
 * the id already: through the operator's scope (`findVisibleConversation`),
 * the visitor's own token (D3), or a sweep over every organisation.
 */
export async function lockChatConversation(
  tx: Pick<Tx, "$queryRaw">,
  conversationId: string,
): Promise<LockedChatConversation | null> {
  const rows = await tx.$queryRaw<LockedChatConversation[]>`
    SELECT c.id, c.organization_id AS "organizationId", c.assignee_id AS "assigneeId",
           c.department_id AS "departmentId", c.is_open AS "isOpen",
           c.last_seq AS "lastSeq",
           c.last_requester_message_at AS "lastRequesterMessageAt",
           c.last_agent_message_at AS "lastAgentMessageAt",
           EXISTS (SELECT 1 FROM helpdesk_tickets t WHERE t.conversation_id = c.id) AS "hasTicket"
      FROM helpdesk_conversations c WHERE c.id = ${conversationId} FOR UPDATE OF c`;
  return rows[0] ?? null;
}

/** A session as its lifecycle decides on it. */
export interface ChatSessionRow {
  id: string;
  state: HelpdeskChatState;
  agentId: string | null;
  departmentId: string | null;
  firstSeq: number;
  queuedAt: Date;
  acceptedAt: Date | null;
  endedAt: Date | null;
  endedBy: string | null;
  idleWarnedAt: Date | null;
}

const SESSION_COLUMNS = {
  id: true,
  state: true,
  agentId: true,
  departmentId: true,
  firstSeq: true,
  queuedAt: true,
  acceptedAt: true,
  endedAt: true,
  endedBy: true,
  idleWarnedAt: true,
} as const;

/**
 * The conversation's session that has not ended, locked until the transaction
 * ends, or null. At most one, by the partial unique index.
 */
export async function lockLiveSession(
  tx: Pick<Tx, "$queryRaw">,
  conversationId: string,
): Promise<ChatSessionRow | null> {
  const rows = await tx.$queryRaw<ChatSessionRow[]>`
    SELECT id, state, agent_id AS "agentId", department_id AS "departmentId",
           first_seq AS "firstSeq", queued_at AS "queuedAt", accepted_at AS "acceptedAt",
           ended_at AS "endedAt", ended_by AS "endedBy", idle_warned_at AS "idleWarnedAt"
      FROM helpdesk_chat_sessions
     WHERE conversation_id = ${conversationId} AND state <> 'ENDED'
       FOR UPDATE`;
  return rows[0] ?? null;
}

/** The conversation's latest session, whatever its state, or null when it never had one. */
export function latestSession(
  tx: Tx,
  organizationId: string,
  conversationId: string,
): Promise<ChatSessionRow | null> {
  return tx.helpdeskChatSession.findFirst({
    where: { conversationId, ...whereForOrg("own_org", organizationId) },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: SESSION_COLUMNS,
  });
}

/**
 * Whether an agent wrote a PUBLIC message in the session's own range of the
 * thread (from its `firstSeq`): a session without one was `missed`. The
 * conversation's `lastAgentMessageAt` would not do: it spans earlier sessions.
 */
export async function agentAnsweredSince(
  tx: Tx,
  conversationId: string,
  firstSeq: number,
): Promise<boolean> {
  const row = await tx.helpdeskMessage.findFirst({
    where: {
      conversationId,
      seq: { gte: firstSeq },
      visibility: "PUBLIC",
      authorType: "AGENT",
    },
    select: { id: true },
  });
  return row !== null;
}

export interface EndSessionData {
  endedBy: string;
  clearAgent: boolean;
  at: Date;
  /** The last `seq` it covers: its own closing event's, or the thread's last. */
  lastSeq: number;
  missed: boolean;
}

/** End the session if it is still where the caller read it. Answers whether this write ended it. */
export async function endChatSession(
  tx: Tx,
  id: string,
  from: HelpdeskChatState,
  data: EndSessionData,
): Promise<boolean> {
  const { count } = await tx.helpdeskChatSession.updateMany({
    where: { id, state: from },
    data: {
      state: "ENDED",
      endedAt: data.at,
      endedBy: data.endedBy,
      lastSeq: data.lastSeq,
      missed: data.missed,
      ...(data.clearAgent ? { agentId: null } : {}),
    },
  });
  return count === 1;
}

export interface MoveSessionData {
  state: HelpdeskChatState;
  /** The new agent; `null` clears it; absent keeps it. */
  agentId?: string | null;
  /** The team it now waits in; absent keeps it. */
  departmentId?: string | null;
  /** Stamped only where the session has none yet: the first time an agent took it. */
  acceptedAt?: Date;
}

/** Move the session if it is still where the caller read it. Answers whether this write moved it. */
export async function moveChatSession(
  tx: Tx,
  id: string,
  from: HelpdeskChatState,
  data: MoveSessionData,
): Promise<boolean> {
  const { count } = await tx.helpdeskChatSession.updateMany({
    where: { id, state: from },
    data: {
      state: data.state,
      ...(data.agentId !== undefined ? { agentId: data.agentId } : {}),
      ...(data.departmentId !== undefined ? { departmentId: data.departmentId } : {}),
    },
  });
  if (count === 1 && data.acceptedAt) {
    await tx.helpdeskChatSession.updateMany({
      where: { id, acceptedAt: null },
      data: { acceptedAt: data.acceptedAt },
    });
  }
  return count === 1;
}

export interface NewSessionData {
  conversationId: string;
  organizationId: string;
  departmentId: string | null;
  firstSeq: number;
  at: Date;
}

/**
 * A new QUEUED session on the conversation. The caller holds the
 * conversation's lock and has found no session that has not ended, so the
 * partial unique index is never what refuses it.
 */
export function insertChatSession(tx: Tx, data: NewSessionData): Promise<ChatSessionRow> {
  return tx.helpdeskChatSession.create({
    data: {
      conversationId: data.conversationId,
      organizationId: data.organizationId,
      departmentId: data.departmentId,
      firstSeq: data.firstSeq,
      queuedAt: data.at,
    },
    select: SESSION_COLUMNS,
  });
}

/** When the conversation's last chat session ended, or null when none has. */
export async function lastChatEndedAt(
  tx: Tx,
  organizationId: string,
  conversationId: string,
): Promise<Date | null> {
  const row = await tx.helpdeskChatSession.aggregate({
    where: { conversationId, ...whereForOrg("own_org", organizationId) },
    _max: { endedAt: true },
  });
  return row._max.endedAt;
}

/** Record that the session's idle warning went out, for the quiet spell it was sent in. */
export async function stampIdleWarning(tx: Tx, id: string, at: Date): Promise<boolean> {
  const { count } = await tx.helpdeskChatSession.updateMany({
    where: { id, state: "ACTIVE" },
    data: { idleWarnedAt: at },
  });
  return count === 1;
}

/** How many chats the agent serves now in the organisation: their ACTIVE sessions. */
export function countActiveChats(organizationId: string, agentId: string): Promise<number> {
  return prisma.helpdeskChatSession.count({
    where: { ...whereForOrg("own_org", organizationId), agentId, state: "ACTIVE" },
  });
}

/**
 * The operator's own chat limit in the organisation (`maxConcurrentChats`),
 * null when they set none or have no profile.
 */
export async function findChatLimit(
  organizationId: string,
  userId: string,
): Promise<number | null> {
  const row = await prisma.helpdeskAgentProfile.findFirst({
    where: { userId, ...whereForOrg("own_org", organizationId) },
    select: { maxConcurrentChats: true },
  });
  return row?.maxConcurrentChats ?? null;
}

/** A department's name, for the visitor's "transferred to" line; null when it is not the organisation's. */
export async function findDepartmentName(
  organizationId: string,
  departmentId: string,
): Promise<Prisma.JsonValue | null> {
  const row = await prisma.department.findFirst({
    where: { id: departmentId, ...whereForOrg("own_org", organizationId) },
    select: { name: true },
  });
  return row?.name ?? null;
}

// ---------------------------------------------------------------------------
// The idle sweep's reads (every organisation: the sweep answers no reader)
// ---------------------------------------------------------------------------

/**
 * Each read below asks only for the rows that are due, by each organisation's
 * own settings: the caller passes the due times of the organisations that
 * answer differently, and the instance's for every other one. Never "the
 * oldest rows of the instance, then a filter in code": one organisation's
 * rows not yet due would fill the page and hold up every other organisation's.
 *
 * Each pages by a keyset cursor (the sort key, then the id), so a row the
 * sweep could not settle is passed over for the rest of the run.
 */

/** Where the last page ended: its last row's sort key and id. */
export interface SweepCursor {
  at: Date;
  id: string;
}

/** A due time per organisation, and the instance's for the organisations not named. */
export interface DueTimes<T> {
  instance: T;
  organizations: ReadonlyMap<string, T>;
}

/** An ACTIVE session and since when nobody has written in it. */
export interface QuietSession {
  sessionId: string;
  conversationId: string;
  organizationId: string;
  /** The later of the requester's last message, the agent's last, and when an agent took it. */
  quietSince: Date;
  idleWarnedAt: Date | null;
}

/** When a quiet session is due: its end, or its warning. */
export interface QuietDueTimes {
  /** Quiet since this or earlier: due to end. */
  endBy: Date;
  /** Quiet since this or earlier, and not warned in this quiet spell: due its warning. */
  warnBy: Date;
}

/**
 * The ACTIVE sessions due their end or their warning, by their organisation's
 * timings, the quietest first, after `after`. "Quiet" is neither side writing:
 * the requester's and the agent's last PUBLIC messages, floored by when an
 * agent took the session (a session just taken is not idle for an old
 * thread). Never `lastMessageAt`: the idle warning and a transfer's line are
 * public messages too, and would restart the clock they measure. A session
 * warned in its quiet spell and not yet due its end is not due.
 */
export function findDueQuietSessions(
  due: DueTimes<QuietDueTimes>,
  limit: number,
  after?: SweepCursor,
): Promise<QuietSession[]> {
  const ids = [...due.organizations.keys()];
  const at = (pick: (times: QuietDueTimes) => Date) =>
    ids.map((id) => pick(due.organizations.get(id)!).toISOString());
  const past = after
    ? Prisma.sql`AND ("quietSince", "sessionId") > (${after.at}, ${after.id})`
    : Prisma.empty;
  return prisma.$queryRaw<QuietSession[]>`
    WITH own AS (
      SELECT * FROM unnest(${ids}::text[], ${at((t) => t.endBy)}::timestamp(3)[],
                           ${at((t) => t.warnBy)}::timestamp(3)[])
                 AS own(organization_id, end_by, warn_by)
    ), quiet AS (
      SELECT s.id AS "sessionId", s.conversation_id AS "conversationId",
             s.organization_id AS "organizationId", s.idle_warned_at AS "idleWarnedAt",
             GREATEST(c.last_requester_message_at, c.last_agent_message_at,
                      s.accepted_at, s.queued_at) AS "quietSince",
             COALESCE(own.end_by, ${due.instance.endBy}) AS end_by,
             COALESCE(own.warn_by, ${due.instance.warnBy}) AS warn_by
        FROM helpdesk_chat_sessions s
        JOIN helpdesk_conversations c ON c.id = s.conversation_id
        LEFT JOIN own ON own.organization_id = s.organization_id
       WHERE s.state = 'ACTIVE'
    )
    SELECT "sessionId", "conversationId", "organizationId", "idleWarnedAt", "quietSince"
      FROM quiet
     WHERE ("quietSince" <= end_by
            OR ("quietSince" <= warn_by
                AND ("idleWarnedAt" IS NULL OR "idleWarnedAt" < "quietSince")))
       ${past}
     ORDER BY "quietSince" ASC, "sessionId" ASC
     LIMIT ${limit}`;
}

/** A ticketless open conversation whose chats have all ended, and when the last one did. */
export interface EndedChatConversation {
  conversationId: string;
  organizationId: string;
  lastEndedAt: Date;
}

/**
 * Open conversations with no ticket and no session that has not ended, whose
 * last session ended at or before their organisation's `closeBy` (past its
 * reopen window, so they close), the longest ended first, after `after`.
 */
export function findClosableChatConversations(
  closeBy: DueTimes<Date>,
  limit: number,
  after?: SweepCursor,
): Promise<EndedChatConversation[]> {
  const ids = [...closeBy.organizations.keys()];
  const times = ids.map((id) => closeBy.organizations.get(id)!.toISOString());
  const past = after
    ? Prisma.sql`AND (e.last_ended_at, c.id) > (${after.at}, ${after.id})`
    : Prisma.empty;
  return prisma.$queryRaw<EndedChatConversation[]>`
    WITH own AS (
      SELECT * FROM unnest(${ids}::text[], ${times}::timestamp(3)[]) AS own(organization_id, close_by)
    )
    SELECT c.id AS "conversationId", c.organization_id AS "organizationId",
           e.last_ended_at AS "lastEndedAt"
      FROM helpdesk_conversations c
      LEFT JOIN own ON own.organization_id = c.organization_id
      JOIN LATERAL (
        SELECT max(s.ended_at) AS last_ended_at FROM helpdesk_chat_sessions s
         WHERE s.conversation_id = c.id
      ) e ON e.last_ended_at IS NOT NULL
     WHERE c.is_open
       AND e.last_ended_at <= COALESCE(own.close_by, ${closeBy.instance})
       AND NOT EXISTS (SELECT 1 FROM helpdesk_tickets t WHERE t.conversation_id = c.id)
       AND NOT EXISTS (
         SELECT 1 FROM helpdesk_chat_sessions l
          WHERE l.conversation_id = c.id AND l.state <> 'ENDED')
       ${past}
     ORDER BY e.last_ended_at ASC, c.id ASC
     LIMIT ${limit}`;
}
