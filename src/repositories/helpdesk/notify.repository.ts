import { prisma } from "../../database/prisma.js";
import { SITE_NAME } from "../../services/helpdesk/core/requester-identity.js";
import { operatorReaderKey } from "./desk.repository.js";
import { REQUESTER_READER } from "./requester.repository.js";

/**
 * What the helpdesk's notices read and write (#182 C10, D-011 §7): the
 * conversation as a notice needs it, the agent's answers not yet told to the
 * requester, and the one column the delayed email moves.
 */

/** The conversation as the dispatcher decides on it; null when there is none. */
export function findNoticeConversation(conversationId: string) {
  return prisma.helpdeskConversation.findUnique({
    where: { id: conversationId },
    select: {
      id: true,
      organizationId: true,
      requesterUserId: true,
      requesterEmail: true,
      requesterLocale: true,
      assigneeId: true,
      departmentId: true,
      lastEmailedPublicSeq: true,
      isOpen: true,
      lastSeq: true,
      requesterName: true,
      requesterVisitor: SITE_NAME,
      ticket: { select: { number: true, subject: true } },
      // #183 D8: the live chat session, if any (at most one has not ended).
      chatSessions: {
        where: { state: { not: "ENDED" } },
        select: { state: true, agentId: true },
        take: 1,
      },
      // Whether it was ever a chat: a requester is still told of an answer
      // after the session ended.
      _count: { select: { chatSessions: true } },
    },
  });
}

export type NoticeConversation = NonNullable<Awaited<ReturnType<typeof findNoticeConversation>>>;

/** How far the requester's receipts say they have received the thread, in `publicSeq`. */
export async function requesterDeliveredSeq(conversationId: string): Promise<number> {
  const row = await prisma.helpdeskReadState.findUnique({
    where: { conversationId_readerKey: { conversationId, readerKey: REQUESTER_READER } },
    select: { deliveredSeq: true },
  });
  return row?.deliveredSeq ?? 0;
}

/**
 * The newest `take` public text answers by an agent after `afterPublicSeq`,
 * newest first. A note has no `publicSeq` and is never one of them; a redacted
 * answer has no text left to send.
 */
export function agentAnswersAfter(conversationId: string, afterPublicSeq: number, take: number) {
  return prisma.helpdeskMessage.findMany({
    where: {
      conversationId,
      visibility: "PUBLIC",
      kind: "TEXT",
      authorType: "AGENT",
      redactedAt: null,
      publicSeq: { gt: afterPublicSeq },
    },
    orderBy: { publicSeq: "desc" },
    take,
    select: { publicSeq: true, body: true },
  });
}

/**
 * Record that the requester was emailed up to `publicSeq`, only if nobody
 * recorded as much already: of two runs over the same answers, one writes and
 * sends. The column only rises.
 */
export async function claimEmailedUpTo(
  conversationId: string,
  publicSeq: number,
): Promise<boolean> {
  const { count } = await prisma.helpdeskConversation.updateMany({
    where: { id: conversationId, lastEmailedPublicSeq: { lt: publicSeq } },
    data: { lastEmailedPublicSeq: publicSeq },
  });
  return count === 1;
}

/** The members of an organisation's department, by account id. */
export async function departmentMemberIds(
  organizationId: string,
  departmentId: string,
): Promise<string[]> {
  const rows = await prisma.departmentMember.findMany({
    where: { departmentId, department: { organizationId } },
    select: { userId: true },
  });
  return rows.map((row) => row.userId);
}

// ---------------------------------------------------------------------------
// #183 D8: what a chat notice counts and quotes
// ---------------------------------------------------------------------------

/** The requester's readable messages: public text, not redacted. */
const REQUESTER_TEXT = {
  visibility: "PUBLIC",
  kind: "TEXT",
  authorType: "REQUESTER",
  redactedAt: null,
} as const;

/** How far an operator has read the conversation, in `seq`; 0 when never. */
export async function operatorReadSeq(conversationId: string, userId: string): Promise<number> {
  const row = await prisma.helpdeskReadState.findUnique({
    where: { conversationId_readerKey: { conversationId, readerKey: operatorReaderKey(userId) } },
    select: { readSeq: true },
  });
  return row?.readSeq ?? 0;
}

/** How many of the requester's messages are after `afterSeq`. */
export function countRequesterMessagesAfter(
  conversationId: string,
  afterSeq: number,
): Promise<number> {
  return prisma.helpdeskMessage.count({
    where: { conversationId, ...REQUESTER_TEXT, seq: { gt: afterSeq } },
  });
}

/** The newest of the requester's messages after `afterSeq`: its text, or null. */
export async function newestRequesterTextAfter(
  conversationId: string,
  afterSeq: number,
): Promise<string | null> {
  const row = await prisma.helpdeskMessage.findFirst({
    where: { conversationId, ...REQUESTER_TEXT, seq: { gt: afterSeq } },
    orderBy: { seq: "desc" },
    select: { body: true },
  });
  return row?.body ?? null;
}

/** How many public text answers by an agent are after `afterPublicSeq`. */
export function countAgentAnswersAfter(
  conversationId: string,
  afterPublicSeq: number,
): Promise<number> {
  return prisma.helpdeskMessage.count({
    where: {
      conversationId,
      visibility: "PUBLIC",
      kind: "TEXT",
      authorType: "AGENT",
      redactedAt: null,
      publicSeq: { gt: afterPublicSeq },
    },
  });
}
