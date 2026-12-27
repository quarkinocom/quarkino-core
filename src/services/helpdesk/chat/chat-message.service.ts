import { isUniqueViolation } from "../../../database/unique-violation.js";
import {
  findMessageByIdempotencyKey,
  lockConversation,
  type HelpdeskMessageRow,
} from "../../../repositories/helpdesk/message.repository.js";
import { raiseRequesterReadState } from "../../../repositories/helpdesk/requester.repository.js";
import {
  findOpenChatsOfVisitor,
  inWidgetTransaction,
  lockVisitor,
  type VisitorKey,
} from "../../../repositories/helpdesk/widget-api.repository.js";
import { ConflictError, NotFoundError, UnauthorizedError } from "../../../utils/app-error.js";
import { appendMessageInTransaction } from "../core/message.service.js";
import { noticeAppended } from "../notify/dispatcher.js";
import { publishAndMark } from "../realtime/republish.js";
import { linkAttachments } from "../requester/attachments.service.js";
import type { RequesterAuthor, RequesterReplyInput } from "../requester/thread.service.js";
import { reopenChatInTransaction, type ReopenOutcome } from "./lifecycle/reopen.service.js";

/**
 * A requester's message in a chat (#183 D3; shared by the widget and, since
 * #340, a guest's link), through D6's reopen (`reopenChatInTransaction`) in one
 * transaction:
 *
 * - a session that has not ended takes the message;
 * - an ended chat within `helpdesk_chat_reopen_minutes` takes a new session
 *   on the same conversation, then the message, and the reopen is settled
 *   (published, routed) after the commit;
 * - past the window, a closed conversation, or one that never had a chat: 409
 *   `helpdesk.chat_ended` (the requester starts a new conversation);
 * - a ticket opened under it since the caller's read: `ticket`, and nothing
 *   written. The caller replies on the ticket, once this holds its lock no more.
 *
 * A reopen never gives a visitor a second chat not ended: with another one
 * live it is 409 `helpdesk.chat_already_open` naming it, decided under the
 * visitor's row, held first as the opening holds it.
 *
 * A retry with the same `clientMessageId` answers the stored message, read
 * before the reopen, so it moves nothing; another author's key is 409.
 *
 * The caller has resolved the conversation as the requester's.
 */

const TAKEN = () => new ConflictError({ messageKey: "helpdesk.message_id_taken" });

export interface ChatWrite {
  conversation: { id: string; organizationId: string };
  /** The visitor the chat is with; null only where it names none. */
  visitor: VisitorKey | null;
  author: RequesterAuthor;
  input: RequesterReplyInput;
  channel: string;
}

export type ChatWritten =
  { kind: "sent" | "replay"; message: HelpdeskMessageRow } | { kind: "ticket" };

export async function writeInChat(write: ChatWrite): Promise<ChatWritten> {
  const { conversation, visitor, author, input } = write;
  const { id } = conversation;
  const idempotency = { clientMessageId: input.clientMessageId };
  type Sent =
    | { message: HelpdeskMessageRow; chat: Extract<ReopenOutcome, { kind: "live" }> }
    | { replay: HelpdeskMessageRow }
    | { ticket: true };
  let sent: Sent;
  try {
    sent = await inWidgetTransaction(async (tx): Promise<Sent> => {
      if (visitor && !(await lockVisitor(tx, visitor.visitorId))) {
        throw new UnauthorizedError({ messageKey: "helpdesk.visitor_token_invalid" });
      }
      if (!(await lockConversation(tx, id))) {
        throw new NotFoundError({ messageKey: "helpdesk.conversation_not_found" });
      }
      const original = await findMessageByIdempotencyKey(id, idempotency, tx);
      if (original) return { replay: original };
      // The same row lock again, in the same transaction: Postgres grants it at once.
      const chat = await reopenChatInTransaction(tx, id);
      if (chat.kind === "refused") {
        if (chat.reason === "ticket") return { ticket: true };
        throw new ConflictError({ messageKey: "helpdesk.chat_ended" });
      }
      if (chat.created && visitor) {
        const other = (await findOpenChatsOfVisitor(visitor, tx)).find((c) => c.id !== id);
        if (other) {
          throw new ConflictError({
            messageKey: "helpdesk.chat_already_open",
            details: { conversationId: other.id },
          });
        }
      }
      const { message } = await appendMessageInTransaction(tx, {
        conversationId: id,
        kind: "TEXT",
        visibility: "PUBLIC",
        author,
        body: input.body,
        channel: write.channel,
        clientMessageId: input.clientMessageId,
      });
      if (input.attachmentIds?.length) {
        await linkAttachments(tx, conversation, author, message.id, input.attachmentIds);
      }
      await raiseRequesterReadState(id, message.publicSeq!, tx);
      return { message, chat };
    });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    const original = await findMessageByIdempotencyKey(id, idempotency);
    if (!original) throw error;
    sent = { replay: original };
  }
  if ("ticket" in sent) return { kind: "ticket" };
  if ("replay" in sent) {
    const { replay } = sent;
    const own =
      replay.authorType === "REQUESTER" &&
      replay.visibility === "PUBLIC" &&
      replay.kind === "TEXT" &&
      replay.authorVisitorId === (author.visitorId ?? null) &&
      replay.authorUserId === (author.userId ?? null);
    if (!own) throw TAKEN();
    return { kind: "replay", message: replay };
  }

  // The reopen's event and routing first: its event's seq is below the message's.
  await sent.chat.settle();
  await publishAndMark(sent.message);
  await noticeAppended(sent.message);
  return { kind: "sent", message: sent.message };
}
