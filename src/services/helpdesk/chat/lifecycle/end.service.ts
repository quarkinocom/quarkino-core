import type { FastifyBaseLogger } from "fastify";
import type { Prisma } from "../../../../generated/prisma/client.js";
import {
  agentAnsweredSince,
  endChatSession,
  inChatTransaction,
  lockChatConversation,
  lockLiveSession,
  type ChatSessionRow,
  type LockedChatConversation,
} from "../../../../repositories/helpdesk/chat-lifecycle.repository.js";
import { ConflictError, ForbiddenError, NotFoundError } from "../../../../utils/app-error.js";
import { AuditAction, recordAudit } from "../../../audit/audit.service.js";
import { visibleConversationOrThrow } from "../../core/conversation.service.js";
import { appendMessageInTransaction, type HelpdeskMessageRow } from "../../core/message.service.js";
import type { OperatorScope } from "../../core/operator-scope.js";
import { publishAndMark } from "../../realtime/republish.js";
import { publishConversationChanged } from "../../realtime/state-events.js";
import { nextChatState, type ChatEndedBy } from "../chat-state.js";

/**
 * How a live chat session ends (#183 D6, `livechat-technical.md` §4.5): the
 * agent ends it from the desk, the visitor from the widget (D3 calls
 * {@link endChatByRequester}), the idle sweep ends a quiet one, and a
 * conversion to a ticket ends it as `converted` (`convert.service.ts`).
 *
 * ## What an end writes, in one transaction
 *
 * 1. The conversation's row is locked, then its live session (the one lock
 *    order of `chat-lifecycle.repository.ts`). Whatever was read before the
 *    lock is read again under it.
 * 2. `nextChatState` decides; a move it refuses (an idle end of a chat that
 *    is not ACTIVE) ends nothing.
 * 3. A PUBLIC SYSTEM event on the thread, `{ type: "chat_ended", by, missed }`:
 *    the visitor's "this chat has ended" and the widget's cue for the rating
 *    prompt; the desk is told on the same path. Published after the commit.
 * 4. The session ends: `endedBy`, `endedAt`, `missed` (no PUBLIC agent message
 *    in its own range of the thread) and `lastSeq` (its closing event's).
 *
 * ## What an end does not do
 *
 * It leaves the conversation open. A visitor who writes again within
 * `helpdesk_chat_reopen_minutes` continues the same thread in a new session
 * (`reopen.service.ts`), and an operator may still convert it to a ticket;
 * the idle sweep closes it once that window has passed with no ticket
 * (`idle.service.ts`). Who served it stays its assignee: the chat is over,
 * not handed back.
 */

type Tx = Prisma.TransactionClient;

/** What an end did, to settle after the commit. */
export interface ChatEnd {
  conversationId: string;
  organizationId: string;
  sessionId: string;
  by: ChatEndedBy;
  missed: boolean;
  /** The operator who ended it, for the audit; null for anybody else. */
  actorId: string | null;
  /** The closing event, to publish; null where the thread took none. */
  event: HelpdeskMessageRow | null;
}

export interface EndInTxOptions {
  by: ChatEndedBy;
  /** The operator ending it, recorded in the event and the audit. */
  actorId?: string;
  now?: Date;
  /**
   * Decide under the lock whether to go on, from what it read. False ends
   * nothing and answers null: the idle sweep's "still quiet?", the desk's
   * "still yours?".
   */
  proceed?: (conversation: LockedChatConversation, session: ChatSessionRow) => boolean;
  /** Write no closing event: the caller writes its own (a conversion says both at once). */
  silent?: boolean;
}

/**
 * End the conversation's live session in `tx`, which must already hold, or be
 * about to take first, the conversation's row lock. Null when there was
 * nothing to end: no live session, a move the machine refuses, or `proceed`
 * said no. Settle the answer with {@link settleChatEnd} after the commit.
 */
export async function endChatInTransaction(
  tx: Tx,
  conversationId: string,
  options: EndInTxOptions,
): Promise<ChatEnd | null> {
  const now = options.now ?? new Date();
  const conversation = await lockChatConversation(tx, conversationId);
  if (!conversation) throw new NotFoundError({ messageKey: "helpdesk.conversation_not_found" });
  const session = await lockLiveSession(tx, conversationId);
  if (!session) return null;
  if (options.proceed && !options.proceed(conversation, session)) return null;

  const outcome = nextChatState(session.state, { type: "end", by: options.by });
  if (outcome.kind !== "change") return null;

  const missed = !(await agentAnsweredSince(tx, conversationId, session.firstSeq));
  let event: HelpdeskMessageRow | null = null;
  // A closed conversation takes no message (C3); a session is ended there by
  // the erasure alone, which writes none either.
  if (!options.silent && conversation.isOpen) {
    ({ message: event } = await appendMessageInTransaction(tx, {
      conversationId,
      kind: "EVENT",
      visibility: "PUBLIC",
      author: { type: "SYSTEM" },
      event: { type: "chat_ended", by: options.by, missed },
      channel: "system",
    }));
  }
  const ended = await endChatSession(tx, session.id, session.state, {
    endedBy: options.by,
    clearAgent: outcome.t.agent === "clear",
    at: now,
    lastSeq: event?.seq ?? conversation.lastSeq,
    missed,
  });
  // The session row is locked by this transaction: nothing else can have moved it.
  if (!ended) throw new Error(`endChatInTransaction: session ${session.id} moved under its lock`);
  return {
    conversationId,
    organizationId: conversation.organizationId,
    sessionId: session.id,
    by: options.by,
    missed,
    actorId: options.actorId ?? null,
    event,
  };
}

/**
 * After the transaction that ended the session committed: publish its closing
 * event, tell the desk, and audit an operator's end. Nothing here fails the end.
 */
export async function settleChatEnd(end: ChatEnd, logger?: FastifyBaseLogger): Promise<ChatEnd> {
  const event = end.event ? await publishAndMark(end.event) : null;
  await publishConversationChanged(end.conversationId);
  if (end.actorId) {
    await recordAudit(
      {
        actorId: end.actorId,
        action: AuditAction.HelpdeskChatEnded,
        targetType: "helpdesk_conversation",
        targetId: end.conversationId,
        organizationId: end.organizationId,
        metadata: { sessionId: end.sessionId, by: end.by, missed: end.missed },
      },
      logger,
    );
  }
  return { ...end, event };
}

/**
 * The visitor ends their chat (`livechat-product.md` §5.4, "End chat"). D3's
 * widget route calls this once it has proved the visitor's token names the
 * conversation; nothing here checks that.
 *
 * Idempotent: a chat already over (ended by the agent, the idle sweep, or a
 * second click) answers null and changes nothing, never an error, since the
 * visitor's intent is met either way. With `tx` given, the caller settles the
 * answer after its own commit.
 */
export async function endChatByRequester(
  tx: Tx | undefined,
  conversationId: string,
  logger?: FastifyBaseLogger,
): Promise<ChatEnd | null> {
  if (tx) return endChatInTransaction(tx, conversationId, { by: "requester" });
  const end = await inChatTransaction((t) =>
    endChatInTransaction(t, conversationId, { by: "requester" }),
  );
  return end ? settleChatEnd(end, logger) : null;
}

/** What the desk's end may do, as the request's grants say. */
export interface EndVerbs {
  /** `helpdesk_assignments.edit` (`helpdesk:assign`): end a chat somebody else serves. */
  assign: boolean;
}

/**
 * The agent ends the chat (`POST …/end`, `livechat-technical.md` §3.2): the
 * one they serve, or with `helpdesk:assign` anybody's, including one still
 * waiting in the queue.
 *
 * - Another organisation's conversation (`helpdesk:oversee@all_orgs`) is 403
 *   `helpdesk.cross_organization_write`: its own operators' to do.
 * - Nothing live to end is 409 `helpdesk.chat_not_live`.
 * - Somebody else's chat, without `helpdesk:assign`, is 409
 *   `helpdesk.not_assigned_to_you`, decided under the lock.
 */
export async function endChatAsAgent(
  scope: OperatorScope,
  verbs: EndVerbs,
  id: string,
  logger?: FastifyBaseLogger,
): Promise<ChatEnd> {
  const visible = await visibleConversationOrThrow(scope, id);
  if (visible.organizationId !== scope.orgId) {
    throw new ForbiddenError({ messageKey: "helpdesk.cross_organization_write" });
  }
  let notYours = false;
  const end = await inChatTransaction((tx) =>
    endChatInTransaction(tx, visible.id, {
      by: "agent",
      actorId: scope.userId,
      proceed: (conversation, session) => {
        const servedBy = session.agentId ?? conversation.assigneeId;
        notYours = !verbs.assign && servedBy !== scope.userId;
        return !notYours;
      },
    }),
  );
  if (notYours) throw new ConflictError({ messageKey: "helpdesk.not_assigned_to_you" });
  if (!end) throw new ConflictError({ messageKey: "helpdesk.chat_not_live" });
  return settleChatEnd(end, logger);
}
