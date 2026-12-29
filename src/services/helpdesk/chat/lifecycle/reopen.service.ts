import type { FastifyBaseLogger } from "fastify";
import type { Prisma } from "../../../../generated/prisma/client.js";
import {
  inChatTransaction,
  insertChatSession,
  latestSession,
  lockChatConversation,
  lockLiveSession,
  moveChatSession,
  type ChatSessionRow,
} from "../../../../repositories/helpdesk/chat-lifecycle.repository.js";
import {
  findOfferedDepartments,
  findWidgetTeamsOf,
} from "../../../../repositories/helpdesk/widget-api.repository.js";
import { NotFoundError } from "../../../../utils/app-error.js";
import { appendMessageInTransaction } from "../../core/message.service.js";
import { publishAndMark } from "../../realtime/republish.js";
import { publishConversationChanged } from "../../realtime/state-events.js";
import {
  assign,
  settleMove,
  unassign,
  type AssignmentMove,
} from "../../routing/assignment.service.js";
import { requestRouting } from "../../routing/triggers.js";
import { nextChatState } from "../chat-state.js";
import { canTakeChat } from "./availability.js";
import { chatTimingsOf } from "./settings.js";

/**
 * A visitor writes again after their chat ended (#183 D6, D-011 §4.4,
 * `livechat-technical.md` §4.5): within `helpdesk_chat_reopen_minutes` the
 * same conversation takes a NEW session, never the old one back (`ENDED` is
 * terminal) and never a second one beside a session that has not ended.
 *
 * D3's widget route calls {@link reopenChat} before it appends the visitor's
 * message, in the same transaction if it likes (`tx`), and settles after its
 * commit. What it answers tells D3 where the message goes:
 *
 * - `live`: the conversation has a session that has not ended now, new
 *   (`created`) or already there (a second tab, a reopen that lost a race to
 *   another: the conversation's lock makes the second find the first's);
 * - `refused` with a `reason`, and the message does not open a session here:
 *   - `ticket`: the conversation has a ticket, so the message is a reply on
 *     the ticket (D-011 §1: a conversation with a ticket takes no new session);
 *   - `expired`: the window has passed; the message starts a new conversation;
 *   - `closed`: the conversation is closed (past its window, or by an erasure);
 *   - `not_chat`: it never had a chat session to reopen.
 *
 * ## Who serves the new session
 *
 * The one who served the last, if they can take a chat now (`availability.ts`):
 * the session starts ACTIVE with them. Otherwise it waits QUEUED in the
 * conversation's team, the conversation is taken back from them through the
 * assignment service (`unassign`, by the system, never a direct write), and
 * routing is asked to look at it.
 *
 * A conversation with NO team takes one as a new chat does (#340): the widget's
 * only offered team, if it offers exactly one now. The assignment service moves
 * it there and routing takes it up. With none to choose, it waits in the
 * organisation's unrouted queue, where the visitor's message tells whoever may
 * take it (`notify/chat.ts`).
 */

type Tx = Prisma.TransactionClient;

export type ReopenRefusal = "ticket" | "expired" | "closed" | "not_chat";

export type ReopenOutcome =
  | {
      kind: "live";
      created: boolean;
      session: ChatSessionRow;
      /** Settle after the commit (publish, route); a no-op for a session that was already there. */
      settle: (logger?: FastifyBaseLogger) => Promise<void>;
    }
  | { kind: "refused"; reason: ReopenRefusal };

const NOTHING = async () => {};

/** The one active team the conversation's widget offers now; null for none, or a choice nobody made. */
async function onlyTeamOffered(
  organizationId: string,
  conversationId: string,
): Promise<string | null> {
  const ids = await findWidgetTeamsOf(organizationId, conversationId);
  const offered = await findOfferedDepartments(organizationId, ids);
  return offered.length === 1 ? offered[0]!.id : null;
}

/** Reopen in `tx` (above). The caller calls the outcome's `settle` after its commit. */
export async function reopenChatInTransaction(
  tx: Tx,
  conversationId: string,
  now: Date = new Date(),
): Promise<ReopenOutcome> {
  const conversation = await lockChatConversation(tx, conversationId);
  if (!conversation) throw new NotFoundError({ messageKey: "helpdesk.conversation_not_found" });
  if (!conversation.isOpen) {
    return { kind: "refused", reason: "closed" };
  }
  if (conversation.hasTicket) return { kind: "refused", reason: "ticket" };

  const live = await lockLiveSession(tx, conversationId);
  if (live) return { kind: "live", created: false, session: live, settle: NOTHING };

  const last = await latestSession(tx, conversation.organizationId, conversationId);
  if (!last?.endedAt) return { kind: "refused", reason: "not_chat" };
  const { reopenMs } = await chatTimingsOf(conversation.organizationId);
  if (now.getTime() - last.endedAt.getTime() >= reopenMs) {
    return { kind: "refused", reason: "expired" };
  }

  const { message: opened } = await appendMessageInTransaction(tx, {
    conversationId,
    kind: "EVENT",
    visibility: "INTERNAL",
    author: { type: "SYSTEM" },
    event: { type: "chat_reopened", afterSessionId: last.id },
    channel: "system",
  });
  let session = await insertChatSession(tx, {
    conversationId,
    organizationId: conversation.organizationId,
    departmentId: conversation.departmentId,
    firstSeq: opened.seq,
    at: now,
  });

  const servedBy = conversation.assigneeId;
  let move: AssignmentMove | null = null;
  if (
    servedBy !== null &&
    (await canTakeChat(conversation.organizationId, servedBy, conversation.departmentId))
  ) {
    const outcome = nextChatState(session.state, { type: "assign" });
    if (outcome.kind === "change") {
      await moveChatSession(tx, session.id, session.state, {
        state: outcome.t.to,
        agentId: servedBy,
        acceptedAt: now,
      });
      session = { ...session, state: outcome.t.to, agentId: servedBy, acceptedAt: now };
    }
  } else {
    const team =
      conversation.departmentId === null
        ? await onlyTeamOffered(conversation.organizationId, conversationId)
        : null;
    if (team !== null) {
      move = await assign(tx, conversationId, {
        assigneeId: null,
        departmentId: team,
        by: "system",
      });
      session = { ...session, departmentId: team };
    } else if (servedBy !== null) {
      move = await unassign(tx, conversationId, { by: "system", onlyIfAssigneeIs: servedBy });
    }
  }

  const queued = session.state === "QUEUED";
  const departmentId = conversation.departmentId;
  return {
    kind: "live",
    created: true,
    session,
    settle: async (logger?: FastifyBaseLogger) => {
      await publishAndMark(opened);
      // `settleMove` asks routing itself for a conversation back in a team's queue.
      if (move) await settleMove(move, logger);
      else if (queued && departmentId !== null) await requestRouting({ conversationId });
      await publishConversationChanged(conversationId);
    },
  };
}

/** Reopen in a transaction of its own, and settle it. */
export async function reopenChat(
  tx: Tx | undefined,
  conversationId: string,
  options: { now?: Date; logger?: FastifyBaseLogger } = {},
): Promise<ReopenOutcome> {
  if (tx) return reopenChatInTransaction(tx, conversationId, options.now);
  const outcome = await inChatTransaction((t) =>
    reopenChatInTransaction(t, conversationId, options.now),
  );
  if (outcome.kind === "live") await outcome.settle(options.logger);
  return outcome;
}
