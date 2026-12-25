import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { whereForOrg } from "../../services/authz/scope.js";
import { REQUESTER_READER, TICKET_VIEW, type RequesterTicketRow } from "./requester.repository.js";

/**
 * What the chat widget's public routes read and write (#183 D3,
 * livechat-technical §3.1): the widget a page renders, the visitor's own
 * conversations, their chat sessions, and the visitor's rating.
 *
 * 🔒 Every conversation read here is keyed by the visitor that asks, the
 * widget it came by and the organisation: `requesterVisitorId` is the
 * visitor's id, the visitor is the widget's (`requesterVisitor.widgetId`), and
 * the conversation is the widget's organisation's. A conversation that names
 * an account is answered only where the request carries that account's
 * session (`userId`), never on the visitor's token alone (rule 1 of the D2
 * security review). The caller resolved the visitor from its token first
 * (`visitor-identity.service.ts`); nothing here takes an id a request named
 * without those three beside it.
 */

type Tx = Prisma.TransactionClient;

/** The channel a widget's conversations come by. */
export const WIDGET_CHANNEL = "widget";

/** What a page renders of a widget, beside what `widgetForPage` decided on. */
export function findWidgetPage(widgetId: string) {
  return prisma.helpdeskWidget.findUnique({
    where: { id: widgetId },
    select: {
      id: true,
      organizationId: true,
      name: true,
      config: true,
      departmentIds: true,
      offlineMode: true,
      organization: { select: { key: true, name: true } },
    },
  });
}

export type WidgetPageRow = NonNullable<Awaited<ReturnType<typeof findWidgetPage>>>;

/** Which of these are the organisation's active departments, with their names, in the order given. */
export async function findOfferedDepartments(organizationId: string, ids: readonly string[]) {
  if (ids.length === 0) return [];
  const rows = await prisma.department.findMany({
    where: { id: { in: [...ids] }, isActive: true, ...whereForOrg("own_org", organizationId) },
    select: { id: true, name: true },
  });
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
}

/** The organisation's operators who declared themselves ONLINE: the unrouted queue's candidates. */
export async function findOnlineAgentIds(organizationId: string): Promise<string[]> {
  const rows = await prisma.helpdeskAgentProfile.findMany({
    where: { status: "ONLINE", ...whereForOrg("own_org", organizationId) },
    select: { userId: true },
  });
  return rows.map((row) => row.userId);
}

/** Who the visitor is to the conversation they ask for: their id, their widget, the account the session proved. */
export interface VisitorKey {
  organizationId: string;
  widgetId: string;
  visitorId: string;
  /** The account of a session the request carries and the route honoured; null for the token alone. */
  userId: string | null;
}

/**
 * The visitor's own conversations, and of those naming an account only the
 * session's (rule 1). Every caller spreads it beside `whereForOrg` for the
 * key's organisation (rule 6: visitor, widget and organisation).
 */
function visitorOwn(key: VisitorKey): Prisma.HelpdeskConversationWhereInput {
  return {
    requesterVisitorId: key.visitorId,
    requesterVisitor: { widgetId: key.widgetId },
    OR:
      key.userId === null
        ? [{ requesterUserId: null }]
        : [{ requesterUserId: null }, { requesterUserId: key.userId }],
  };
}

const SESSION_VIEW = {
  id: true,
  state: true,
  departmentId: true,
  agentId: true,
  queuedAt: true,
  endedAt: true,
  endedBy: true,
  ratingUp: true,
  ratedAt: true,
} as const satisfies Prisma.HelpdeskChatSessionSelect;

const CONVERSATION_VIEW = {
  id: true,
  organizationId: true,
  requesterUserId: true,
  isOpen: true,
  // The requester's counters only: never `lastSeq`, which counts the notes too.
  lastPublicSeq: true,
  lastMessageAt: true,
  createdAt: true,
  departmentId: true,
  ticket: { select: { number: true, status: true } },
  chatSessions: { orderBy: { createdAt: "desc" }, take: 1, select: SESSION_VIEW },
  readStates: { where: { readerKey: REQUESTER_READER }, select: { readSeq: true } },
} as const satisfies Prisma.HelpdeskConversationSelect;

export type VisitorConversationRow = Prisma.HelpdeskConversationGetPayload<{
  select: typeof CONVERSATION_VIEW;
}>;

/** One of the visitor's conversations, or null: missing, another's and an account's without its session alike. */
export function findVisitorConversation(
  key: VisitorKey,
  conversationId: string,
): Promise<VisitorConversationRow | null> {
  return prisma.helpdeskConversation.findFirst({
    where: {
      id: conversationId,
      ...whereForOrg("own_org", key.organizationId),
      ...visitorOwn(key),
    },
    select: CONVERSATION_VIEW,
  });
}

/**
 * One of the visitor's conversations that is a ticket (an offline message
 * became one), as the requester's thread service takes it; null otherwise.
 */
export function findVisitorTicket(
  key: VisitorKey,
  conversationId: string,
): Promise<RequesterTicketRow | null> {
  return prisma.helpdeskConversation.findFirst({
    where: {
      id: conversationId,
      ...whereForOrg("own_org", key.organizationId),
      ...visitorOwn(key),
      ticket: { isNot: null },
    },
    select: TICKET_VIEW,
  });
}

/** The visitor's conversations, newest activity first. */
export async function listVisitorConversations(
  key: VisitorKey,
  page: { skip: number; take: number },
): Promise<{ rows: VisitorConversationRow[]; total: number }> {
  const where = { ...whereForOrg("own_org", key.organizationId), ...visitorOwn(key) };
  const [rows, total] = await prisma.$transaction([
    prisma.helpdeskConversation.findMany({
      where,
      select: CONVERSATION_VIEW,
      orderBy: [{ lastMessageAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
      skip: page.skip,
      take: page.take,
    }),
    prisma.helpdeskConversation.count({ where }),
  ]);
  return { rows, total };
}

/** The visitor's conversations that hold a chat not ended, oldest first: what one more chat would sit beside. */
export function findOpenChatsOfVisitor(key: VisitorKey, client: Tx | typeof prisma = prisma) {
  return client.helpdeskConversation.findMany({
    where: {
      ...whereForOrg("own_org", key.organizationId),
      ...visitorOwn(key),
      chatSessions: { some: { state: { not: "ENDED" } } },
    },
    select: { id: true },
    orderBy: { createdAt: "asc" },
  });
}

/** The visitor's open conversations a realtime ticket may follow: theirs alone, naming no account. */
export function findFollowableConversations(key: Omit<VisitorKey, "userId">, take: number) {
  return prisma.helpdeskConversation.findMany({
    where: {
      ...whereForOrg("own_org", key.organizationId),
      ...visitorOwn({ ...key, userId: null }),
      isOpen: true,
    },
    select: { id: true },
    orderBy: [{ lastMessageAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
    take,
  });
}

/**
 * Hold the visitor's row until the transaction ends: two chats opened at once
 * by one visitor queue here, so the second sees the first (one open chat per
 * visitor). Null when the visitor is gone or revoked meanwhile.
 */
export async function lockVisitor(tx: Tx, visitorId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "helpdesk_visitors"
    WHERE "id" = ${visitorId} AND "revoked_at" IS NULL
    FOR UPDATE`;
  return rows.length === 1;
}

/**
 * Keep what the visitor told the pre-chat form, where the visitor has nothing
 * yet; never a name on a site's visitor, whose name is the site's word.
 */
export async function rememberVisitorContact(
  tx: Tx,
  visitorId: string,
  contact: { name: string | null; email: string | null; phone: string | null },
): Promise<void> {
  for (const field of ["name", "email", "phone"] as const) {
    const value = contact[field];
    if (value === null) continue;
    await tx.helpdeskVisitor.updateMany({
      // A site's visitor (#183 D9) keeps the site's word for its name, which
      // the desk shows as the site's: a typed one stays on the conversation.
      where: { id: visitorId, [field]: null, ...(field === "name" ? { externalId: null } : {}) },
      data: { [field]: value },
    });
  }
}

/**
 * The address of the account a conversation names, and whether the account
 * proved it: where an account's transcript goes (#183 D3), never an address a
 * request or a visitor carried.
 */
export function findAccountAddress(userId: string) {
  return prisma.user.findUnique({
    where: { id: userId },
    select: { email: true, emailVerifiedAt: true },
  });
}

/** The visitor's address for a transcript, as stored. */
export async function findVisitorEmail(visitorId: string): Promise<string | null> {
  const row = await prisma.helpdeskVisitor.findUnique({
    where: { id: visitorId },
    select: { email: true },
  });
  return row?.email ?? null;
}

/** Store the visitor's address only where none is stored: false when one already was. */
export async function setVisitorEmailOnce(visitorId: string, email: string): Promise<boolean> {
  const { count } = await prisma.helpdeskVisitor.updateMany({
    where: { id: visitorId, email: null, revokedAt: null },
    data: { email },
  });
  return count === 1;
}

export interface WidgetConversationInsert {
  organizationId: string;
  /** The opening message's `clientMessageId`: a retry opens nothing new. */
  externalThreadId: string;
  requesterVisitorId: string;
  requesterUserId: string | null;
  requesterName: string | null;
  requesterEmail: string | null;
  requesterPhone: string | null;
  requesterLocale: string | null;
  departmentId: string | null;
}

/** A widget's new conversation. A second one for the same key throws P2002. */
export function insertWidgetConversation(tx: Tx, data: WidgetConversationInsert) {
  return tx.helpdeskConversation.create({
    data: { ...data, channel: WIDGET_CHANNEL },
    select: { id: true },
  });
}

/** The conversation one opening's key already opened, in the organisation, with whose it is. */
export function findWidgetOpening(organizationId: string, externalThreadId: string) {
  return prisma.helpdeskConversation.findUnique({
    where: {
      organizationId_channel_externalThreadId: {
        organizationId,
        channel: WIDGET_CHANNEL,
        externalThreadId,
      },
      ...whereForOrg("own_org", organizationId),
    },
    select: { id: true, requesterVisitorId: true },
  });
}

/** A new chat session, queued, from the conversation's first message. */
export function insertChatSession(
  tx: Tx,
  data: {
    conversationId: string;
    organizationId: string;
    departmentId: string | null;
    firstSeq: number;
    pageUrl: string | null;
    queuedAt: Date;
  },
) {
  return tx.helpdeskChatSession.create({ data, select: { id: true } });
}

/**
 * The conversation's latest session, held until the transaction ends: what a
 * send, an end or a rating decides on. Null when the conversation never had one.
 */
export async function lockLatestSession(tx: Tx, conversationId: string) {
  const rows = await tx.$queryRaw<
    { id: string; state: "QUEUED" | "OFFERED" | "ACTIVE" | "ENDED"; ratingUp: boolean | null }[]
  >`
    SELECT "id", "state"::text AS "state", "rating_up" AS "ratingUp"
    FROM "helpdesk_chat_sessions"
    WHERE "conversation_id" = ${conversationId}
    ORDER BY "created_at" DESC, "id" DESC
    LIMIT 1
    FOR UPDATE`;
  return rows[0] ?? null;
}

/** Close the session's range at the conversation's last `seq` (it ended). */
export async function closeSessionRange(tx: Tx, sessionId: string, conversationId: string) {
  await tx.$executeRaw`
    UPDATE "helpdesk_chat_sessions" s SET "last_seq" = c."last_seq"
    FROM "helpdesk_conversations" c
    WHERE s."id" = ${sessionId} AND c."id" = ${conversationId}`;
}

/**
 * Whether an operator has answered in the conversation (a public message
 * they wrote): before that, a transcript may not go to an address nobody proved
 * (#183 D3 review), or the shop's mail server relays what a stranger typed.
 */
export async function conversationHasOperatorAnswer(
  organizationId: string,
  conversationId: string,
): Promise<boolean> {
  const row = await prisma.helpdeskMessage.findFirst({
    where: {
      conversation: { id: conversationId, organizationId },
      authorType: "AGENT",
      visibility: "PUBLIC",
      // Something an operator wrote, not an event told in their name.
      kind: "TEXT",
    },
    select: { id: true },
  });
  return row !== null;
}

/** Whether a public message of an agent falls in the session's range: if none, the chat was missed. */
export async function sessionHadAgentReply(
  tx: Tx,
  conversationId: string,
  sessionId: string,
): Promise<boolean> {
  const rows = await tx.$queryRaw<{ n: bigint }[]>`
    SELECT count(*) AS "n" FROM "helpdesk_messages" m
    JOIN "helpdesk_chat_sessions" s ON s."id" = ${sessionId}
    WHERE m."conversation_id" = ${conversationId}
      AND m."author_type" = 'AGENT' AND m."visibility" = 'PUBLIC' AND m."kind" = 'TEXT'
      AND m."seq" >= s."first_seq"`;
  return Number(rows[0]?.n ?? 0) > 0;
}

export async function markSessionMissed(tx: Tx, sessionId: string): Promise<void> {
  await tx.helpdeskChatSession.update({ where: { id: sessionId }, data: { missed: true } });
}

/** The rating, once: only an ended session nobody rated yet. False when it was rated (or not ended). */
export async function rateSession(
  tx: Tx,
  sessionId: string,
  rating: { up: boolean; comment: string | null; at: Date },
): Promise<boolean> {
  const { count } = await tx.helpdeskChatSession.updateMany({
    where: { id: sessionId, state: "ENDED", ratingUp: null },
    data: { ratingUp: rating.up, ratingComment: rating.comment, ratedAt: rating.at },
  });
  return count === 1;
}

/** Where a queued session waits: 1 for the first in its department's queue (or the organisation's unrouted one). */
export async function queuePositionOf(
  organizationId: string,
  departmentId: string | null,
  queuedAt: Date,
): Promise<number> {
  const ahead = await prisma.helpdeskChatSession.count({
    where: {
      ...whereForOrg("own_org", organizationId),
      departmentId,
      state: "QUEUED",
      queuedAt: { lt: queuedAt },
    },
  });
  return ahead + 1;
}

/** Raise the requester's delivered place, never lower, held to what exists. */
export async function raiseRequesterDelivered(
  conversationId: string,
  deliveredSeq: number,
): Promise<void> {
  await prisma.$executeRaw`
    INSERT INTO "helpdesk_read_states"
      ("conversation_id", "reader_key", "user_id", "delivered_seq", "read_seq", "updated_at")
    VALUES (${conversationId}, ${REQUESTER_READER}, NULL, ${deliveredSeq}, 0, now())
    ON CONFLICT ("conversation_id", "reader_key") DO UPDATE SET
      "delivered_seq" = GREATEST("helpdesk_read_states"."delivered_seq", EXCLUDED."delivered_seq"),
      "updated_at" = now()`;
}

/** The requester's two places in the conversation. */
export async function requesterPlaces(
  conversationId: string,
): Promise<{ deliveredSeq: number; readSeq: number }> {
  const row = await prisma.helpdeskReadState.findUnique({
    where: { conversationId_readerKey: { conversationId, readerKey: REQUESTER_READER } },
    select: { deliveredSeq: true, readSeq: true },
  });
  return { deliveredSeq: row?.deliveredSeq ?? 0, readSeq: row?.readSeq ?? 0 };
}

/** The agent's display name as a visitor is shown it (their profile's, else their first name). */
export async function agentDisplayName(
  organizationId: string,
  userId: string,
): Promise<string | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      firstName: true,
      helpdeskAgentProfiles: { where: { organizationId }, select: { displayName: true } },
    },
  });
  return user ? (user.helpdeskAgentProfiles[0]?.displayName ?? user.firstName ?? null) : null;
}

/** Long enough for an opening queued behind another of the same visitor. */
const WIDGET_TX = { maxWait: 10_000, timeout: 10_000 } as const;

export function inWidgetTransaction<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
  return prisma.$transaction(work, WIDGET_TX);
}
