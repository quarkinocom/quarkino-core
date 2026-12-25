import type { Prisma } from "../../../../generated/prisma/client.js";
import {
  findLiveSession,
  lockLiveSession,
  moveSession,
  type SessionMove,
} from "../../../../repositories/helpdesk/chat-routing.repository.js";
import { ConflictError } from "../../../../utils/app-error.js";
import { nextChatState, type ChatEvent } from "../chat-state.js";
import { assertRoomFor } from "./capacity.js";

/**
 * A chat's session follows its conversation's owner (#183 D5,
 * `livechat-technical.md` §4.2).
 *
 * The assignment service is the one writer of `assigneeId`; the desk's claim,
 * release and assign, routing's hand-out and the departed-member sweep all
 * reach it. It calls {@link followAssignment} in the same transaction, after it
 * wrote the owner, so whichever path moved the conversation, its live session
 * moves with it and the two never disagree:
 *
 * - a new owner where there was none: the session goes ACTIVE with them as its
 *   agent (`acceptedAt` stamped the first time);
 * - another owner: it stays ACTIVE and changes agent;
 * - no owner any more: it goes back to QUEUED;
 * - another team while it waits: it waits in that team's queue.
 *
 * ## Capacity
 *
 * Routing's hand-out and an operator's own claim are refused (409
 * `helpdesk.over_capacity`) when the operator already serves their limit
 * (`capacity.ts`). An assignment by an operator with `helpdesk:assign` is a
 * deliberate act and is not: the lead's override, as `force` is in the
 * proposal.
 *
 * ## Locks
 *
 * The caller holds the conversation's row. This takes the operator's chat lock
 * next, then the session's row: the one order, so two of these never wait on
 * each other in a circle.
 */

type Tx = Prisma.TransactionClient;

/** The parts of an assignment move a session follows. */
export interface FollowedMove {
  conversationId: string;
  organizationId: string;
  how: "claim" | "release" | "assign" | "unassign";
  by: { userId: string } | "system";
  from: { assigneeId: string | null; departmentId: string | null };
  to: { assigneeId: string | null; departmentId: string | null };
}

/** Whether this move hands a waiting chat to somebody who must have room for it. */
const countsCapacity = (move: FollowedMove) => move.by === "system" || move.how === "claim";

const offerOut = () => new ConflictError({ messageKey: "helpdesk.already_claimed" });

/**
 * Move the conversation's live session, if it has one, as its owner just
 * moved. A conversation with no live session (a ticket, or a chat that ended)
 * is left alone.
 */
export async function followAssignment(tx: Tx, move: FollowedMove): Promise<void> {
  const seen = await findLiveSession(tx, move.conversationId);
  if (!seen) return;

  const ownerChanges = move.to.assigneeId !== move.from.assigneeId;
  const handedOut = ownerChanges && move.to.assigneeId !== null;
  if (handedOut && seen.state !== "ACTIVE" && countsCapacity(move)) {
    await assertRoomFor(tx, move.organizationId, move.to.departmentId, move.to.assigneeId!);
  }

  const session = await lockLiveSession(tx, move.conversationId);
  if (!session) return;

  let event: ChatEvent | null = null;
  if (handedOut) event = { type: "assign" };
  else if (ownerChanges) event = { type: "requeue" };

  const data: SessionMove = { state: session.state };
  if (event) {
    const outcome = nextChatState(session.state, event);
    // An offer is out (accept mode): it is answered before anybody else is given the chat.
    if (outcome.kind === "refused") throw offerOut();
    if (outcome.kind === "change") {
      const { t } = outcome;
      data.state = t.to;
      if (t.agent === "set") data.agentId = move.to.assigneeId;
      if (t.agent === "clear") data.agentId = null;
      if (t.stamp === "acceptedAt" && session.acceptedAt === null) data.acceptedAt = new Date();
    }
  }
  // The queue a chat waits in is its conversation's team.
  if (move.to.departmentId !== session.departmentId) data.departmentId = move.to.departmentId;
  if (Object.keys(data).length === 1 && data.state === session.state) return;

  if (!(await moveSession(tx, session.id, session.state, data))) throw offerOut();
}
