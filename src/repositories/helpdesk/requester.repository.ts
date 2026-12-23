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

/** The reader key of the requester's own place in a conversation (`HelpdeskReadState`). */
export const REQUESTER_READER = "requester";

const TICKET_VIEW = {
  id: true,
  organizationId: true,
  channel: true,
  requesterUserId: true,
  requesterEmail: true,
  requesterName: true,
  requesterLocale: true,
  isOpen: true,
  lastPublicSeq: true,
  lastMessageAt: true,
  createdAt: true,
  organization: { select: { key: true, name: true } },
  ticket: {
    select: {
      number: true,
      subject: true,
      status: true,
      priority: true,
      solvedAt: true,
      closedAt: true,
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

/**
 * The ticket a guest link opens: the link names the conversation and its
 * organisation, and the conversation must still be a guest's (no account).
 */
export function findTicketOfGuest(organizationId: string, conversationId: string) {
  return prisma.helpdeskConversation.findFirst({
    where: {
      id: conversationId,
      // The organisation the guest's link names.
      ...whereForOrg("own_org", organizationId),
      requesterUserId: null,
      ticket: { isNot: null },
    },
    select: TICKET_VIEW,
  });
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

/**
 * Write the conversation's `isOpen` from its ticket's status (D-011 §4.2:
 * open while the ticket is neither SOLVED nor CLOSED, or a chat session has
 * not ended). Stamps `closedAt` when it turns false and clears it when it turns
 * true; a conversation already where it should be is not written.
 */
export async function recomputeIsOpen(
  tx: Prisma.TransactionClient,
  conversationId: string,
  now: Date,
): Promise<void> {
  await tx.$executeRaw`
    UPDATE "helpdesk_conversations" AS c SET
      "is_open" = s.open,
      "closed_at" = CASE WHEN s.open THEN NULL ELSE ${now}::timestamp END,
      "updated_at" = ${now}::timestamp
    FROM (
      SELECT
        COALESCE((SELECT t."status" NOT IN ('SOLVED', 'CLOSED')
                    FROM "helpdesk_tickets" t WHERE t."conversation_id" = ${conversationId}), FALSE)
        OR EXISTS (SELECT 1 FROM "helpdesk_chat_sessions" cs
                    WHERE cs."conversation_id" = ${conversationId} AND cs."state" <> 'ENDED')
        AS open
    ) AS s
    WHERE c."id" = ${conversationId} AND c."is_open" IS DISTINCT FROM s.open`;
}

/** The guest's conversation as their link email needs it, or null. */
export function findGuestConversationForLink(conversationId: string) {
  return prisma.helpdeskConversation.findFirst({
    where: { id: conversationId, requesterUserId: null, ticket: { isNot: null } },
    select: {
      id: true,
      organizationId: true,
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
