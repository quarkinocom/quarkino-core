import type { FastifyBaseLogger } from "fastify";
import {
  inChatTransaction,
  latestSession,
  lockChatConversation,
  lockLiveSession,
} from "../../../../repositories/helpdesk/chat-lifecycle.repository.js";
import { ConflictError, ForbiddenError, NotFoundError } from "../../../../utils/app-error.js";
import { AuditAction, recordAudit } from "../../../audit/audit.service.js";
import { visibleConversationOrThrow } from "../../core/conversation.service.js";
import { appendMessageInTransaction, type HelpdeskMessageRow } from "../../core/message.service.js";
import type { OperatorScope } from "../../core/operator-scope.js";
import { publishAndMark } from "../../realtime/republish.js";
import { publishConversationChanged, publishTicketChanged } from "../../realtime/state-events.js";
import { applyDeskTicketEvent } from "../../ticket/desk-ticket.service.js";
import { openTicket } from "../../ticket/ticket.service.js";
import { endChatInTransaction, settleChatEnd, type ChatEnd } from "./end.service.js";

/**
 * A chat becomes a ticket (#183 D6, D-011 §1, `livechat-technical.md` §2.1):
 * the conversation gets a ticket row and keeps everything else. No message is
 * copied: the thread the visitor and the agent wrote is the ticket's thread.
 *
 * In one transaction, under the conversation's lock:
 *
 * 1. A conversation that already has a ticket is 409 `helpdesk.ticket_exists`;
 *    a closed one (past its reopen window, or by its requester's erasure) is 409
 *    `helpdesk.closed_read_only`. A live chat somebody else serves is 409
 *    `helpdesk.not_assigned_to_you` without `helpdesk:assign`, as its end is.
 * 2. The live session, if there is one, ends `converted` (`end.service.ts`,
 *    silent: the conversion's own event says both). A chat that had already
 *    ended (by the visitor, the agent or the idle sweep, before or while the
 *    conversion waited for the lock) converts all the same: the follow-up is
 *    what a conversion is for.
 * 3. C4's `openTicket` numbers it (source `chat`, the latest session), and its
 *    status moves NEW → OPEN only through C4's machine (`applyDeskTicketEvent`,
 *    `agent_acted`), which writes its internal `ticket_status` event.
 * 4. A PUBLIC SYSTEM event, `{ type: "chat_converted", ticketNumber }`: the
 *    visitor's "we'll follow up", and the end of the chat on their side.
 *
 * After the commit: the events are published, the screens told of the ticket
 * and the conversation, and the conversion audited
 * (`helpdesk.conversation.converted_to_ticket`). From then on the conversation
 * takes no new chat session (`reopen.service.ts` answers `ticket`).
 */

export interface ConvertInput {
  /** Up to 250 characters; the route's schema holds it. */
  subject: string;
  priority?: "LOW" | "NORMAL" | "HIGH" | "URGENT";
}

export interface ChatConversion {
  conversationId: string;
  ticketNumber: number;
  /** The session the conversion ended, if one was live. */
  ended: ChatEnd | null;
}

/** `POST …/convert-to-ticket` (above). */
export async function convertChatToTicket(
  scope: OperatorScope,
  verbs: { assign: boolean },
  id: string,
  input: ConvertInput,
  logger?: FastifyBaseLogger,
): Promise<ChatConversion> {
  const visible = await visibleConversationOrThrow(scope, id);
  if (visible.organizationId !== scope.orgId) {
    throw new ForbiddenError({ messageKey: "helpdesk.cross_organization_write" });
  }
  const by = { userId: scope.userId };
  const now = new Date();

  const done = await inChatTransaction(async (tx) => {
    const conversation = await lockChatConversation(tx, visible.id);
    if (!conversation) throw new NotFoundError({ messageKey: "helpdesk.conversation_not_found" });
    if (conversation.hasTicket) throw new ConflictError({ messageKey: "helpdesk.ticket_exists" });
    if (!conversation.isOpen) {
      throw new ConflictError({ messageKey: "helpdesk.closed_read_only" });
    }

    const live = await lockLiveSession(tx, visible.id);
    if (live && !verbs.assign && (live.agentId ?? conversation.assigneeId) !== scope.userId) {
      throw new ConflictError({ messageKey: "helpdesk.not_assigned_to_you" });
    }

    const ended = await endChatInTransaction(tx, visible.id, {
      by: "converted",
      actorId: scope.userId,
      now,
      silent: true,
    });
    const session = await latestSession(tx, conversation.organizationId, visible.id);
    const ticket = await openTicket(tx, {
      conversationId: visible.id,
      organizationId: conversation.organizationId,
      subject: input.subject,
      ...(input.priority ? { priority: input.priority } : {}),
      ...(session ? { source: { type: "chat", id: session.id } } : {}),
    });
    const status = await applyDeskTicketEvent(tx, visible.id, { type: "agent_acted" }, by);
    const { message } = await appendMessageInTransaction(tx, {
      conversationId: visible.id,
      kind: "EVENT",
      visibility: "PUBLIC",
      author: { type: "SYSTEM" },
      event: { type: "chat_converted", ticketNumber: ticket.number },
      channel: "system",
    });
    return {
      ended,
      ticketNumber: ticket.number,
      statusEvent: status.event,
      moved: status.moved,
      converted: message,
    };
  });

  const events: (HelpdeskMessageRow | null)[] = [done.statusEvent, done.converted];
  for (const event of events) if (event) await publishAndMark(event);
  const ended = done.ended ? await settleChatEnd({ ...done.ended, actorId: null }, logger) : null;
  await publishTicketChanged(visible.id, { moved: done.moved });
  await publishConversationChanged(visible.id);
  await recordAudit(
    {
      actorId: scope.userId,
      action: AuditAction.HelpdeskConversationConvertedToTicket,
      targetType: "helpdesk_conversation",
      targetId: visible.id,
      organizationId: visible.organizationId,
      metadata: {
        ticketNumber: done.ticketNumber,
        endedSessionId: done.ended?.sessionId ?? null,
      },
    },
    logger,
  );
  return { conversationId: visible.id, ticketNumber: done.ticketNumber, ended };
}
