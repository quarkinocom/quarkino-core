import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type { HelpdeskTicketStatus } from "../../generated/prisma/enums.js";
import { whereForOrg } from "../../services/authz/scope.js";

/**
 * What a requester reads of their own tickets (#182 C6): a signed-in person
 * across every organisation they wrote to, and a guest on the one conversation
 * their link names.
 *
 * Every read here selects the requester's view and nothing wider: the PUBLIC
 * counters and messages, never `lastSeq`, a note, an assignee or a department.
 * A conversation is reached only with a ticket, and only by the requester the
 * caller names (their account) or the conversation their link opened.
 */

/** A ticket's `sourceType` when it follows a closed one; `sourceId` is that one's conversation (#340). */
export const TICKET_SOURCE = "ticket";

/** The reader key of the requester's own place in a conversation (`HelpdeskReadState`). */
export const REQUESTER_READER = "requester";

export const TICKET_VIEW = {
  id: true,
  organizationId: true,
  // Never the requester's address or name: the view is what they are shown.
  lastPublicSeq: true,
  lastMessageAt: true,
  createdAt: true,
  isOpen: true,
  closedAt: true,
  requesterVisitorId: true,
  organization: { select: { key: true, name: true } },
  ticket: {
    select: {
      number: true,
      subject: true,
      status: true,
      priority: true,
      solvedAt: true,
      closedAt: true,
      sourceType: true,
      sourceId: true,
    },
  },
  readStates: { where: { readerKey: REQUESTER_READER }, select: { readSeq: true } },
} satisfies Prisma.HelpdeskConversationSelect;

export type RequesterTicketRow = Prisma.HelpdeskConversationGetPayload<{
  select: typeof TICKET_VIEW;
}>;

/** One of this account's tickets, in whichever organisation, or null (missing or not theirs alike). */
export function findTicketOfUser(userId: string, conversationId: string) {
  return prisma.helpdeskConversation.findFirst({
    where: { id: conversationId, requesterUserId: userId, ticket: { isNot: null } },
    select: TICKET_VIEW,
  });
}

/** A conversation a guest's link opens: a ticket, or a chat (#340). */
const GUEST_OPENS: Prisma.HelpdeskConversationWhereInput = {
  OR: [{ ticket: { isNot: null } }, { chatSessions: { some: {} } }],
};

/**
 * The conversation a guest link opens, a ticket or a chat: the link names it
 * and its organisation, and it must still be a guest's (no account).
 */
export function findConversationOfGuest(organizationId: string, conversationId: string) {
  return prisma.helpdeskConversation.findFirst({
    where: {
      id: conversationId,
      // The organisation the guest's link names.
      ...whereForOrg("own_org", organizationId),
      requesterUserId: null,
      ...GUEST_OPENS,
    },
    select: TICKET_VIEW,
  });
}

/** A ticket beside another, as a follow-up link names it. */
export interface LinkedTicket {
  conversationId: string;
  number: number;
}

/**
 * The tickets opened from these ones (#340: `source` is `ticket`, the closed
 * one's id), and those they were opened from, by the id asked about. Only among
 * the same requester's: the door the ids came through is asked of both ends.
 */
export async function findFollowUps(
  requester: { userId: string } | { guestOf: string },
  rows: readonly {
    id: string;
    ticket: { sourceType: string | null; sourceId: string | null } | null;
  }[],
): Promise<{ from: Map<string, LinkedTicket>; next: Map<string, LinkedTicket[]> }> {
  const from = new Map<string, LinkedTicket>();
  const next = new Map<string, LinkedTicket[]>();
  if (rows.length === 0) return { from, next };
  const theirs: Prisma.HelpdeskConversationWhereInput =
    "userId" in requester
      ? { requesterUserId: requester.userId }
      : { ...whereForOrg("own_org", requester.guestOf), requesterUserId: null };
  const sources = rows.flatMap((row) =>
    row.ticket?.sourceType === TICKET_SOURCE && row.ticket.sourceId ? [row.ticket.sourceId] : [],
  );
  const select = { conversationId: true, number: true, sourceId: true } as const;
  const [parents, children] = await Promise.all([
    sources.length === 0
      ? []
      : prisma.helpdeskTicket.findMany({
          where: { conversationId: { in: sources }, conversation: { is: theirs } },
          select,
        }),
    prisma.helpdeskTicket.findMany({
      where: {
        sourceType: TICKET_SOURCE,
        sourceId: { in: rows.map((row) => row.id) },
        conversation: { is: theirs },
      },
      select,
      orderBy: { number: "asc" },
    }),
  ]);
  const byId = new Map(parents.map((p) => [p.conversationId, p]));
  for (const row of rows) {
    const parent =
      row.ticket?.sourceType === TICKET_SOURCE ? byId.get(row.ticket.sourceId ?? "") : undefined;
    if (parent) from.set(row.id, { conversationId: parent.conversationId, number: parent.number });
  }
  for (const child of children) {
    const list = next.get(child.sourceId!) ?? [];
    list.push({ conversationId: child.conversationId, number: child.number });
    next.set(child.sourceId!, list);
  }
  return { from, next };
}

/** This account's tickets, newest activity first, across organisations. */
export async function listTicketsOfUser(
  userId: string,
  statuses: readonly HelpdeskTicketStatus[] | null,
  page: { skip: number; take: number },
): Promise<{ rows: RequesterTicketRow[]; total: number }> {
  const where: Prisma.HelpdeskConversationWhereInput = {
    requesterUserId: userId,
    ticket: statuses ? { is: { status: { in: [...statuses] } } } : { isNot: null },
  };
  const [rows, total] = await prisma.$transaction([
    prisma.helpdeskConversation.findMany({
      where,
      select: TICKET_VIEW,
      // A conversation with no public message yet sorts by when it was opened.
      orderBy: [{ lastMessageAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
      skip: page.skip,
      take: page.take,
    }),
    prisma.helpdeskConversation.count({ where }),
  ]);
  return { rows, total };
}

const MESSAGE_VIEW = {
  id: true,
  publicSeq: true,
  authorType: true,
  authorUserId: true,
  body: true,
  redactedAt: true,
  createdAt: true,
} satisfies Prisma.HelpdeskMessageSelect;

export type RequesterMessageRow = Prisma.HelpdeskMessageGetPayload<{
  select: typeof MESSAGE_VIEW;
}>;

/**
 * The public TEXT messages of a conversation, by `publicSeq`: after a seq
 * (ascending), or before one (the newest first, for scrolling back). A note
 * never has a `publicSeq` and an event is not served to a requester.
 */
export function listPublicMessages(
  conversationId: string,
  window: { afterSeq?: number; beforeSeq?: number; limit: number },
): Promise<RequesterMessageRow[]> {
  const backwards = window.beforeSeq !== undefined;
  return prisma.helpdeskMessage.findMany({
    where: {
      conversationId,
      visibility: "PUBLIC",
      kind: "TEXT",
      publicSeq: backwards ? { lt: window.beforeSeq } : { gt: window.afterSeq ?? 0 },
    },
    select: MESSAGE_VIEW,
    orderBy: { publicSeq: backwards ? "desc" : "asc" },
    take: window.limit,
  });
}

/** One message as a requester may see it, or null: a note, an event, another conversation's. */
export function findPublicMessage(conversationId: string, messageId: string) {
  return prisma.helpdeskMessage.findFirst({
    where: { id: messageId, conversationId, visibility: "PUBLIC", kind: "TEXT" },
    select: MESSAGE_VIEW,
  });
}

/**
 * What the requester is shown an operator as, in the conversation's
 * organisation: their agent profile's display name, else their first name.
 * Never an address.
 */
export async function agentNamesIn(
  organizationId: string,
  userIds: readonly string[],
): Promise<Map<string, string | null>> {
  if (userIds.length === 0) return new Map();
  const users = await prisma.user.findMany({
    where: { id: { in: [...userIds] } },
    select: {
      id: true,
      firstName: true,
      helpdeskAgentProfiles: { where: { organizationId }, select: { displayName: true } },
    },
  });
  return new Map(
    users.map((user) => [
      user.id,
      user.helpdeskAgentProfiles[0]?.displayName ?? user.firstName ?? null,
    ]),
  );
}

/**
 * Raise the requester's read place to `readSeq`, never lower: a late receipt
 * for an older message is not a step back. Both counters, since a requester
 * who read a message has received it.
 */
export async function raiseRequesterReadState(
  conversationId: string,
  readSeq: number,
  client: Pick<Prisma.TransactionClient, "$executeRaw"> = prisma,
): Promise<void> {
  await client.$executeRaw`
    INSERT INTO "helpdesk_read_states"
      ("conversation_id", "reader_key", "user_id", "delivered_seq", "read_seq", "updated_at")
    VALUES (${conversationId}, ${REQUESTER_READER}, NULL, ${readSeq}, ${readSeq}, now())
    ON CONFLICT ("conversation_id", "reader_key") DO UPDATE SET
      "delivered_seq" = GREATEST("helpdesk_read_states"."delivered_seq", EXCLUDED."delivered_seq"),
      "read_seq" = GREATEST("helpdesk_read_states"."read_seq", EXCLUDED."read_seq"),
      "updated_at" = now()`;
}

/** The requester's read place after a receipt. */
export async function requesterReadSeq(conversationId: string): Promise<number> {
  const row = await prisma.helpdeskReadState.findUnique({
    where: { conversationId_readerKey: { conversationId, readerKey: REQUESTER_READER } },
    select: { readSeq: true },
  });
  return row?.readSeq ?? 0;
}

/** The guest's ticket as their link email needs it, or, with `chat`, their chat; else null. */
export function findGuestConversationForLink(
  conversationId: string,
  options: { chat?: boolean } = {},
) {
  return prisma.helpdeskConversation.findFirst({
    where: {
      id: conversationId,
      requesterUserId: null,
      ...(options.chat ? GUEST_OPENS : { ticket: { isNot: null } }),
    },
    select: {
      id: true,
      organizationId: true,
      requesterName: true,
      requesterEmail: true,
      requesterLocale: true,
      ticket: { select: { number: true, subject: true } },
    },
  });
}

/** Long enough for a reply queued behind others on the conversation's row lock. */
const REQUESTER_TX = { maxWait: 10_000, timeout: 10_000 } as const;

/** Run `work` in one transaction: a requester's ticket event and its message land together. */
export function inRequesterTransaction<T>(
  work: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(work, REQUESTER_TX);
}

/** What a signed-in requester's new conversation records of them: their name, as now. */
export function findRequesterIdentity(userId: string) {
  return prisma.user.findUnique({
    where: { id: userId },
    select: { firstName: true, lastName: true },
  });
}
