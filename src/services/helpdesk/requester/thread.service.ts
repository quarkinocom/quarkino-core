import { isUniqueViolation } from "../../../database/unique-violation.js";
import {
  findMessageByIdempotencyKey,
  lockConversation,
  type HelpdeskMessageRow,
} from "../../../repositories/helpdesk/message.repository.js";
import {
  agentNamesIn,
  findPublicMessage,
  inRequesterTransaction,
  listPublicMessages,
  raiseRequesterReadState,
  requesterReadSeq,
  type RequesterTicketRow,
} from "../../../repositories/helpdesk/requester.repository.js";
import { ConflictError, NotFoundError } from "../../../utils/app-error.js";
import { appendMessageInTransaction, type AppendAuthor } from "../core/message.service.js";
import { requesterSeen } from "../notify/attention.js";
import { noticeAppended } from "../notify/dispatcher.js";
import { publishAndMark } from "../realtime/republish.js";
import { moveOf, publishTicketChanged, type TicketMove } from "../realtime/state-events.js";
import { applyTicketEvent } from "../ticket/ticket.service.js";
import { attachmentsOfMessages, linkAttachments } from "./attachments.service.js";
import { toRequesterMessage, type RequesterMessageView } from "./ticket-view.js";

/**
 * The thread of a ticket as its requester works it (#182 C6), whoever the
 * requester is: an account under `/me/helpdesk`, or a guest through their link.
 * The caller has resolved the conversation as theirs; this file never widens it.
 *
 * ## A reply and its status move are one transaction
 *
 * The conversation's row is locked first, then the ticket's (the order every
 * writer takes them in). The requester's reply is C4's `requester_replied`:
 * a PENDING, ON_HOLD or SOLVED ticket becomes OPEN (from SOLVED a reopen,
 * `reopenCount` + 1), a CLOSED one refuses it, and the message is C3's append.
 * Either both land or neither does. A retry with the same `clientMessageId`
 * is answered with the stored message before anything moves, so a retry
 * never reopens a ticket twice.
 */

/** The requester's author, as the append takes it: an account, or a guest (neither id). */
export type RequesterAuthor = Extract<AppendAuthor, { type: "REQUESTER" }>;

const NOT_FOUND = () => new NotFoundError({ messageKey: "helpdesk.conversation_not_found" });
const TAKEN = () => new ConflictError({ messageKey: "helpdesk.message_id_taken" });

/** Whether a stored message is this requester's own: same type, same account (or none). */
function isOwn(message: HelpdeskMessageRow, author: RequesterAuthor): boolean {
  return (
    message.authorType === "REQUESTER" &&
    message.authorUserId === (author.userId ?? null) &&
    message.authorVisitorId === (author.visitorId ?? null)
  );
}

export interface RequesterReplyInput {
  body: string;
  clientMessageId: string;
  attachmentIds?: readonly string[];
}

export interface RequesterReplyResult {
  message: RequesterMessageView;
  /** False: the same `clientMessageId` was already stored, and this is it (answer 200). */
  created: boolean;
}

/** The stored message a retry stands for, as the requester may see it; another author's is taken. */
async function replayOf(
  conversation: RequesterTicketRow,
  original: HelpdeskMessageRow,
  author: RequesterAuthor,
): Promise<RequesterReplyResult> {
  if (!isOwn(original, author)) throw TAKEN();
  const visible = await findPublicMessage(conversation.id, original.id);
  if (!visible) throw TAKEN();
  const [message] = await viewsOf(conversation, [visible]);
  return { message: message!, created: false };
}

/** Reply on the requester's ticket: reopen it where C4 says so, append, publish. */
export async function replyAsRequester(
  conversation: RequesterTicketRow,
  author: RequesterAuthor,
  input: RequesterReplyInput,
  channel: string,
  now: Date = new Date(),
): Promise<RequesterReplyResult> {
  const key = { clientMessageId: input.clientMessageId };
  let appended: HelpdeskMessageRow | { replay: HelpdeskMessageRow };
  let ticketMove: TicketMove | null = null;
  try {
    appended = await inRequesterTransaction(async (tx) => {
      if (!(await lockConversation(tx, conversation.id))) throw NOT_FOUND();
      // A retry is answered before the ticket moves: it must not reopen twice.
      const original = await findMessageByIdempotencyKey(conversation.id, key, tx);
      if (original) return { replay: original };

      const moved = await applyTicketEvent(tx, conversation.id, { type: "requester_replied" }, now);
      if (!moved) throw NOT_FOUND();
      // CLOSED is terminal (C4): the requester opens a new ticket from it,
      // which names it as its source (#340, `requester/follow-up.ts`).
      if (moved.kind === "refused") {
        throw new ConflictError({ messageKey: "helpdesk.closed_read_only" });
      }
      ticketMove = moveOf(moved);
      const { message } = await appendMessageInTransaction(tx, {
        conversationId: conversation.id,
        kind: "TEXT",
        visibility: "PUBLIC",
        author,
        body: input.body,
        channel,
        clientMessageId: input.clientMessageId,
      });
      if (input.attachmentIds?.length) {
        await linkAttachments(tx, conversation, author, message.id, input.attachmentIds);
      }
      // The requester has read what they wrote.
      await raiseRequesterReadState(conversation.id, message.publicSeq!, tx);
      return message;
    });
  } catch (error) {
    // Two sends with one key in parallel: the loser's transaction rolled back.
    if (isUniqueViolation(error)) {
      const original = await findMessageByIdempotencyKey(conversation.id, key);
      if (original) return replayOf(conversation, original, author);
    }
    throw error;
  }
  if ("replay" in appended) return replayOf(conversation, appended.replay, author);

  // After the commit, as every append publishes; a failed publish is the sweep's.
  await publishAndMark(appended);
  await publishTicketChanged(conversation.id, { moved: ticketMove });
  await noticeAppended(appended, now);
  const visible = await findPublicMessage(conversation.id, appended.id);
  const [message] = await viewsOf(conversation, [visible!]);
  return { message: message!, created: true };
}

/**
 * The requester marks their own ticket solved (C4's `requester_solved`). A
 * solved ticket stays solved (the same answer, nothing written twice); a
 * closed one refuses it.
 */
export async function solveAsRequester(
  conversation: RequesterTicketRow,
  now: Date = new Date(),
): Promise<void> {
  const ticketMove = await inRequesterTransaction(async (tx) => {
    if (!(await lockConversation(tx, conversation.id))) throw NOT_FOUND();
    const moved = await applyTicketEvent(tx, conversation.id, { type: "requester_solved" }, now);
    if (!moved) throw NOT_FOUND();
    if (moved.kind === "refused") {
      throw new ConflictError({ messageKey: "helpdesk.closed_read_only" });
    }
    return moveOf(moved);
  });
  await publishTicketChanged(conversation.id, { moved: ticketMove });
}

/**
 * Raise the requester's read place, held to what exists. The place after it.
 * A receipt also says the thread is open now (`requesterSeen`), one that raises
 * nothing included: that is the page's 30 s ping.
 */
export async function receiptAsRequester(
  conversation: RequesterTicketRow,
  readSeq: number,
): Promise<number> {
  await raiseRequesterReadState(conversation.id, Math.min(readSeq, conversation.lastPublicSeq));
  await requesterSeen(conversation.id);
  return requesterReadSeq(conversation.id);
}

export interface ThreadWindow {
  afterSeq?: number;
  beforeSeq?: number;
  limit: number;
}

/** A window of the public thread, oldest first, and the newest seq the requester can read. */
export async function threadOf(
  conversation: RequesterTicketRow,
  window: ThreadWindow,
): Promise<{ items: RequesterMessageView[]; lastSeq: number }> {
  const rows = await listPublicMessages(conversation.id, window);
  // `beforeSeq` reads backwards; the answer is always in thread order.
  if (window.beforeSeq !== undefined) rows.reverse();
  return { items: await viewsOf(conversation, rows), lastSeq: conversation.lastPublicSeq };
}

/** One public message of the conversation, as its requester reads it. */
export async function requesterMessageOf(
  conversation: Pick<RequesterTicketRow, "id" | "organizationId">,
  messageId: string,
): Promise<RequesterMessageView | null> {
  const visible = await findPublicMessage(conversation.id, messageId);
  return visible ? (await viewsOf(conversation, [visible]))[0]! : null;
}

async function viewsOf(
  conversation: Pick<RequesterTicketRow, "id" | "organizationId">,
  rows: Awaited<ReturnType<typeof listPublicMessages>>,
): Promise<RequesterMessageView[]> {
  const agentIds = [
    ...new Set(
      rows
        .filter((row) => row.authorType !== "REQUESTER" && row.authorUserId)
        .map((row) => row.authorUserId!),
    ),
  ];
  const [names, files] = await Promise.all([
    agentNamesIn(conversation.organizationId, agentIds),
    attachmentsOfMessages(rows.map((row) => row.id)),
  ]);
  return rows.map((row) => toRequesterMessage(row, names, files.get(row.id) ?? []));
}
