import { prisma } from "../../database/prisma.js";
import { SITE_NAME } from "../../services/helpdesk/core/requester-identity.js";
import { Prisma } from "../../generated/prisma/client.js";
import type { OperatorScope } from "../../services/helpdesk/core/operator-scope.js";
import { conversationSql, conversationWhere } from "../../services/helpdesk/core/visibility.js";
import { TICKET_SOURCE } from "./requester.repository.js";

/**
 * The operator desk's reads (#182 C5a, D-011 §9.1).
 *
 * Two kinds of function, and the difference is the whole rule:
 *
 * - a **list or a count** takes the operator's scope and ANDs the visibility
 *   predicate into its own `where` (`conversationWhere`, `conversationSql`);
 * - a **read of one conversation's parts** (its ticket, its session, its
 *   messages, the caller's read state) takes a conversation id that the caller
 *   has ALREADY resolved through `findVisibleConversation`. None of them loads
 *   the conversation itself, so none of them can be the place a conversation
 *   outside the scope is reached. `helpdesk-visible-loads.test.ts` holds both.
 */

/** The reader key of an operator's read state (D-011 §4.6). */
export const operatorReaderKey = (userId: string) => `user:${userId}`;

const OPERATOR = { select: { id: true, firstName: true, lastName: true } } as const;

/** What one row of the desk's list needs, read in the list's own query. */
const summarySelect = (userId: string) =>
  ({
    id: true,
    organizationId: true,
    channel: true,
    departmentId: true,
    assignee: OPERATOR,
    isOpen: true,
    closedAt: true,
    isSpam: true,
    tags: true,
    requesterName: true,
    requesterVisitor: SITE_NAME,
    // Shown only to an operator who speaks for the instance (`conversation.service.ts`).
    requesterUser: { select: { firstName: true, lastName: true } },
    lastSeq: true,
    lastPublicSeq: true,
    lastMessageAt: true,
    lastRequesterMessageAt: true,
    lastAgentMessageAt: true,
    lastPreview: true,
    version: true,
    createdAt: true,
    updatedAt: true,
    ticket: { select: { number: true, subject: true, status: true, priority: true } },
    chatSessions: {
      where: { state: { not: "ENDED" } },
      select: { id: true, state: true, agentId: true, queuedAt: true },
      take: 1,
    },
    readStates: { where: { readerKey: operatorReaderKey(userId) }, select: { readSeq: true } },
  }) satisfies Prisma.HelpdeskConversationSelect;

export type ConversationSummaryRow = Prisma.HelpdeskConversationGetPayload<{
  select: ReturnType<typeof summarySelect>;
}>;

export interface ConversationPageQuery {
  /** The caller's filters, the list contract's and the view's: they only narrow. */
  narrowing: Prisma.HelpdeskConversationWhereInput[];
  orderBy: Prisma.HelpdeskConversationOrderByWithRelationInput[];
  skip: number;
  take: number;
}

/**
 * One page of the conversations the operator may see, and how many there are.
 * One `where` for both, so the total never counts a row the page could not show.
 */
export async function readConversationPage(scope: OperatorScope, query: ConversationPageQuery) {
  const where: Prisma.HelpdeskConversationWhereInput = {
    AND: [conversationWhere(scope), ...query.narrowing],
  };
  const [rows, total] = await prisma.$transaction([
    prisma.helpdeskConversation.findMany({
      where,
      orderBy: query.orderBy,
      skip: query.skip,
      take: query.take,
      select: summarySelect(scope.userId),
    }),
    prisma.helpdeskConversation.count({ where }),
  ]);
  return { rows, total };
}

export interface OpenCounts {
  mine: number;
  unassigned: number;
  department: number;
  all: number;
  chatsWaiting: number;
  byDepartment: Record<string, number>;
}

/**
 * The desk's badges: open conversations the operator may see, counted by
 * queue, in one pass over the table and one grouped by department.
 * `teamIds` is the department view's own set (the operator's teams, with
 * `helpdesk:work`), so `department` is the list's `view=department` total.
 */
export async function countOpenConversations(
  scope: OperatorScope,
  teamIds: readonly string[],
): Promise<OpenCounts> {
  const visible = conversationSql(scope, "c");
  const inTeams =
    teamIds.length > 0
      ? Prisma.sql`c.department_id = ANY(${[...teamIds]}::text[])`
      : Prisma.sql`FALSE`;
  const [[totals], groups] = await Promise.all([
    prisma.$queryRaw<
      {
        mine: bigint;
        unassigned: bigint;
        department: bigint;
        all: bigint;
        chatsWaiting: bigint;
      }[]
    >(Prisma.sql`
      SELECT
        count(*) FILTER (WHERE c.assignee_id = ${scope.userId}) AS mine,
        count(*) FILTER (WHERE c.assignee_id IS NULL) AS unassigned,
        count(*) FILTER (WHERE ${inTeams}) AS department,
        count(*) AS "all",
        count(*) FILTER (WHERE EXISTS (
          SELECT 1 FROM helpdesk_chat_sessions s
          WHERE s.conversation_id = c.id AND s.state = 'QUEUED'
        )) AS "chatsWaiting"
      FROM helpdesk_conversations c
      WHERE c.is_open AND ${visible}`),
    prisma.$queryRaw<{ departmentId: string; n: bigint }[]>(Prisma.sql`
      SELECT c.department_id AS "departmentId", count(*) AS n
      FROM helpdesk_conversations c
      WHERE c.is_open AND c.department_id IS NOT NULL AND ${visible}
      GROUP BY c.department_id`),
  ]);
  return {
    mine: Number(totals?.mine ?? 0),
    unassigned: Number(totals?.unassigned ?? 0),
    department: Number(totals?.department ?? 0),
    all: Number(totals?.all ?? 0),
    chatsWaiting: Number(totals?.chatsWaiting ?? 0),
    byDepartment: Object.fromEntries(groups.map((g) => [g.departmentId, Number(g.n)])),
  };
}

/**
 * The parts of a conversation the caller already holds (`findVisibleConversation`):
 * its ticket, the session that has not ended, its assignee, the requester's
 * account and the caller's read state.
 */
export async function readConversationParts(conversationId: string, userId: string) {
  const [ticket, session, readState, followed] = await Promise.all([
    prisma.helpdeskTicket.findUnique({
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
    }),
    prisma.helpdeskChatSession.findFirst({
      where: { conversationId, state: { not: "ENDED" } },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        state: true,
        departmentId: true,
        agentId: true,
        agent: OPERATOR,
        firstSeq: true,
        queuedAt: true,
        offeredAt: true,
        acceptedAt: true,
        pageUrl: true,
      },
    }),
    prisma.helpdeskReadState.findUnique({
      where: { conversationId_readerKey: { conversationId, readerKey: operatorReaderKey(userId) } },
      select: { readSeq: true },
    }),
    // A mention or a collaboration is not a following, though it is a row here too.
    prisma.helpdeskParticipant.count({ where: { conversationId, userId, role: "follower" } }),
  ]);
  return { ticket, session, readSeq: readState?.readSeq ?? 0, following: followed > 0 };
}

/**
 * The tickets linked to this one as follow-ups (#340): the closed one it was
 * opened from, and those opened from it. Each only where the operator sees it:
 * one that went to another team is not named.
 */
export async function findVisibleFollowUps(
  scope: OperatorScope,
  conversationId: string,
  ticket: { sourceType: string | null; sourceId: string | null },
) {
  const visible = { conversation: { is: conversationWhere(scope) } };
  const select = { conversationId: true, number: true } as const;
  const [followUpOf, followUps] = await Promise.all([
    ticket.sourceType === TICKET_SOURCE && ticket.sourceId
      ? prisma.helpdeskTicket.findFirst({
          where: { conversationId: ticket.sourceId, ...visible },
          select,
        })
      : null,
    prisma.helpdeskTicket.findMany({
      where: { sourceType: TICKET_SOURCE, sourceId: conversationId, ...visible },
      select,
      orderBy: { number: "asc" },
    }),
  ]);
  return { followUpOf, followUps };
}

/** An operator by name, or null. */
export function findOperatorName(userId: string) {
  return prisma.user.findUnique({ where: { id: userId }, ...OPERATOR });
}

/** The requester's account, for the panel's fallbacks: read only for an operator of the instance (#182 T1). */
export function findRequesterAccount(userId: string) {
  return prisma.user.findUnique({
    where: { id: userId },
    select: { firstName: true, lastName: true, email: true, phone: true, locale: true },
  });
}

/**
 * How many OTHER conversations of the same requester the operator may see:
 * the requester panel's "previous" figure. Through the scope, so a figure is
 * never a count of conversations the caller could not open.
 */
export function countOtherConversationsOf(
  scope: OperatorScope,
  excludeId: string,
  requester: Prisma.HelpdeskConversationWhereInput[],
) {
  if (requester.length === 0) return Promise.resolve(0);
  return prisma.helpdeskConversation.count({
    where: { AND: [conversationWhere(scope), { id: { not: excludeId } }, { OR: requester }] },
  });
}

/**
 * What the message page needs, by `seq`. `authorUser` is joined for every
 * row; the service shows it only for a staff author (`staffAuthorId`).
 */
const messageSelect = {
  id: true,
  seq: true,
  publicSeq: true,
  kind: true,
  visibility: true,
  authorType: true,
  authorUserId: true,
  authorUser: OPERATOR,
  body: true,
  event: true,
  channel: true,
  clientMessageId: true,
  rev: true,
  editedAt: true,
  redactedAt: true,
  createdAt: true,
} satisfies Prisma.HelpdeskMessageSelect;

export interface MessageWindow {
  afterSeq?: number | undefined;
  beforeSeq?: number | undefined;
  /** One more than the page, so the caller can tell whether more lie beyond it. */
  take: number;
  /** `desc` takes the ones closest to `beforeSeq` (or the newest); the caller reverses them. */
  direction: "asc" | "desc";
}

/** A window of a conversation's messages, notes included, for an operator. */
export function readMessageWindow(conversationId: string, window: MessageWindow) {
  const seq: Prisma.IntFilter = {};
  if (window.afterSeq !== undefined) seq.gt = window.afterSeq;
  if (window.beforeSeq !== undefined) seq.lt = window.beforeSeq;
  return prisma.helpdeskMessage.findMany({
    where: { conversationId, ...(Object.keys(seq).length > 0 ? { seq } : {}) },
    orderBy: { seq: window.direction },
    take: window.take,
    select: messageSelect,
  });
}

/**
 * Raise an operator's read state on a conversation to `readSeq`, never lower
 * it, and count it delivered as far: one statement, so two tabs posting at
 * once leave the higher of the two.
 */
export async function raiseOperatorReadState(
  conversationId: string,
  userId: string,
  readSeq: number,
): Promise<void> {
  await prisma.$executeRaw`
    INSERT INTO helpdesk_read_states
      (conversation_id, reader_key, user_id, delivered_seq, read_seq, updated_at)
    VALUES (${conversationId}, ${operatorReaderKey(userId)}, ${userId}, ${readSeq}, ${readSeq}, now())
    ON CONFLICT (conversation_id, reader_key) DO UPDATE SET
      read_seq = GREATEST(helpdesk_read_states.read_seq, EXCLUDED.read_seq),
      delivered_seq = GREATEST(helpdesk_read_states.delivered_seq, EXCLUDED.read_seq),
      updated_at = now()
    WHERE EXCLUDED.read_seq > helpdesk_read_states.read_seq
       OR EXCLUDED.read_seq > helpdesk_read_states.delivered_seq`;
}
