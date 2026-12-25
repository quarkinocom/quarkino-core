import type { FastifyBaseLogger } from "fastify";
import {
  findDepartmentName,
  inChatTransaction,
  lockChatConversation,
  lockLiveSession,
  moveChatSession,
} from "../../../../repositories/helpdesk/chat-lifecycle.repository.js";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "../../../../utils/app-error.js";
import { AuditAction, recordAudit } from "../../../audit/audit.service.js";
import { visibleConversationOrThrow } from "../../core/conversation.service.js";
import { appendMessageInTransaction, type HelpdeskMessageRow } from "../../core/message.service.js";
import type { OperatorScope } from "../../core/operator-scope.js";
import { publishAndMark } from "../../realtime/republish.js";
import { assign, settleMove, type AssignmentMove } from "../../routing/assignment.service.js";
import { nextChatState, type ChatState } from "../chat-state.js";
import { canTakeChat, teamCanTakeChat } from "./availability.js";

/**
 * Handing a live chat to another agent or another team (#183 D6,
 * `livechat-technical.md` §4.6, `livechat-product.md` §5.3).
 *
 * ## Who may
 *
 * `helpdesk:assign` any chat in their scope; `helpdesk:work` alone the chat
 * they serve, decided under the conversation's lock: of two transfers of one
 * chat by its agent, the first moves it and the second finds it is no longer
 * theirs (409 `helpdesk.not_assigned_to_you`). Another organisation's
 * conversation is 403 `helpdesk.cross_organization_write`.
 *
 * ## To where
 *
 * - **An agent** (`toAgentId`, with `toDepartmentId` if they are to take it in
 *   another team): they must be able to take a chat now (`availability.ts`:
 *   ONLINE, present, able to work it there, under their own limit), else 422
 *   `helpdesk.transfer_target_unavailable`. The session stays ACTIVE with its
 *   new agent (from the queue, it becomes ACTIVE).
 * - **A team** (`toDepartmentId` alone): somebody on it other than the caller
 *   must be able to take a chat now, else the same 422. The session goes back
 *   to QUEUED in that team, unowned, and routing is asked to hand it out.
 *
 * Presence lives in Redis, so availability is read before the transaction and
 * cannot be held by it; the rest is decided under the lock.
 *
 * ## Through the assignment service
 *
 * The conversation's owner and team move only through C5b's `assign`, in this
 * transaction: it checks the team is the organisation's and active under a
 * share lock (a deactivation waits, then refuses it), that the person can work
 * it, writes the internal event with the note, and is settled after the commit
 * (published, audited as an assignment, routed). This adds the session's move,
 * a PUBLIC SYSTEM event for the visitor, `{ type: "chat_transferred", to }`
 * (with the team's id and name for a team; never the agent's identity: whether
 * the visitor sees agents' names is the widget's setting), and its own audit
 * entry, `helpdesk.conversation.transferred`, without the note.
 */

export interface TransferInput {
  toAgentId?: string;
  toDepartmentId?: string;
  /** Why: written on the thread for the next agent, never audited. */
  note: string;
}

/** What the desk's transfer may do, as the request's grants say. */
export interface TransferVerbs {
  /** `helpdesk_assignments.edit` (`helpdesk:assign`). */
  assign: boolean;
}

export interface ChatTransfer {
  move: AssignmentMove;
  sessionId: string;
  sessionFrom: ChatState;
  sessionTo: ChatState;
  event: HelpdeskMessageRow | null;
}

const unavailable = (field: "toAgentId" | "toDepartmentId") =>
  new ValidationError(
    { [field]: "helpdesk.transfer_target_unavailable" },
    { messageKey: "helpdesk.transfer_target_unavailable" },
  );

/** `POST …/transfer` (above). */
export async function transferChat(
  scope: OperatorScope,
  verbs: TransferVerbs,
  id: string,
  input: TransferInput,
  logger?: FastifyBaseLogger,
): Promise<ChatTransfer> {
  const visible = await visibleConversationOrThrow(scope, id);
  if (visible.organizationId !== scope.orgId) {
    throw new ForbiddenError({ messageKey: "helpdesk.cross_organization_write" });
  }
  const { toAgentId, toDepartmentId } = input;
  // The route's schema asks for one of the two (400 otherwise).
  if (toAgentId === undefined && toDepartmentId === undefined) {
    throw new Error("transferChat: no agent and no team to transfer to");
  }
  const organizationId = visible.organizationId;
  if (toAgentId !== undefined) {
    const team = toDepartmentId ?? visible.departmentId;
    if (!(await canTakeChat(organizationId, toAgentId, team))) throw unavailable("toAgentId");
  } else if (!(await teamCanTakeChat(organizationId, toDepartmentId!, scope.userId))) {
    throw unavailable("toDepartmentId");
  }
  const departmentName = toDepartmentId
    ? await findDepartmentName(organizationId, toDepartmentId)
    : null;

  const by = { userId: scope.userId };
  const done = await inChatTransaction(async (tx) => {
    const conversation = await lockChatConversation(tx, visible.id);
    if (!conversation) throw new NotFoundError({ messageKey: "helpdesk.conversation_not_found" });
    const session = await lockLiveSession(tx, visible.id);
    if (!session) throw new ConflictError({ messageKey: "helpdesk.chat_not_live" });
    if (!verbs.assign && (session.agentId ?? conversation.assigneeId) !== scope.userId) {
      throw new ConflictError({ messageKey: "helpdesk.not_assigned_to_you" });
    }
    const outcome = nextChatState(
      session.state,
      toAgentId !== undefined ? { type: "assign" } : { type: "requeue" },
    );
    if (outcome.kind === "refused") {
      throw new ConflictError({ messageKey: "helpdesk.chat_transfer_refused" });
    }

    const move = await assign(tx, visible.id, {
      assigneeId: toAgentId ?? null,
      ...(toDepartmentId !== undefined ? { departmentId: toDepartmentId } : {}),
      note: input.note,
      by,
    });
    if (!move.changed) {
      return {
        move,
        sessionId: session.id,
        sessionFrom: session.state,
        sessionTo: session.state,
        event: null,
      };
    }

    const to = outcome.kind === "change" ? outcome.t.to : session.state;
    await moveChatSession(tx, session.id, session.state, {
      state: to,
      ...(outcome.kind === "change" && outcome.t.agent === "set" ? { agentId: toAgentId! } : {}),
      ...(outcome.kind === "change" && outcome.t.agent === "clear" ? { agentId: null } : {}),
      ...(outcome.kind === "change" && outcome.t.stamp === "acceptedAt"
        ? { acceptedAt: new Date() }
        : {}),
      ...(toDepartmentId !== undefined ? { departmentId: toDepartmentId } : {}),
    });
    const { message } = await appendMessageInTransaction(tx, {
      conversationId: visible.id,
      kind: "EVENT",
      visibility: "PUBLIC",
      author: { type: "SYSTEM" },
      event:
        toAgentId !== undefined
          ? { type: "chat_transferred", to: "agent" }
          : {
              type: "chat_transferred",
              to: "department",
              department: { id: toDepartmentId!, name: departmentName },
            },
      channel: "system",
    });
    return {
      move,
      sessionId: session.id,
      sessionFrom: session.state,
      sessionTo: to,
      event: message,
    };
  });

  const move = await settleMove(done.move, logger);
  if (!move.changed) return { ...done, move };
  const event = done.event ? await publishAndMark(done.event) : null;
  await recordAudit(
    {
      actorId: scope.userId,
      action: AuditAction.HelpdeskConversationTransferred,
      targetType: "helpdesk_conversation",
      targetId: visible.id,
      organizationId,
      metadata: {
        sessionId: done.sessionId,
        to: toAgentId !== undefined ? "agent" : "department",
        from: { ...move.from, state: done.sessionFrom },
        moved: { ...move.to, state: done.sessionTo },
      },
    },
    logger,
  );
  return { ...done, move, event };
}
