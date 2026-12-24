import type { HelpdeskTicketStatus } from "../../../generated/prisma/enums.js";
import { findConversationSnapshot } from "../../../repositories/helpdesk/realtime.repository.js";
import { forgetConversationAccess } from "./audiences.js";
import {
  agentMoved,
  deliverBestEffort,
  deskConversation,
  queueRemoved,
  deskTicket,
  requesterSeesMove,
  summaries,
  threadTicket,
  type Said,
} from "./events.js";

/**
 * The state events (#182 C9, D-011 §5.4): what a write that is not a message
 * tells the open screens, AFTER its transaction committed. Each is one line in
 * the service that made the write, and each publishes a snapshot of the
 * committed row, without `strict`: nothing here fails the write, and nothing
 * here is retried. What a client must not miss is a message, which the
 * append publishes at least once (`publisher.ts`); every operator move also
 * writes an internal EVENT message, so the desk is told of it on that path
 * too, and a client that was away re-reads by REST.
 *
 * Kept apart from `publisher.ts`, whose one export the append's tests replace.
 */

/** What a move told about, as `settleMove` hands it over (C5b's `AssignmentMove`). */
export interface MovedConversation {
  conversationId: string;
  organizationId: string;
  by: { userId: string } | "system";
  from: { assigneeId: string | null; departmentId: string | null };
  to: { assigneeId: string | null; departmentId: string | null };
  changed: boolean;
}

/**
 * An assignment moved (C5b's `settleMove`): the desk's `conversation`, the
 * operators it left and reached (`agent.unassigned`, `agent.assigned`), the
 * queue it left (`queue.removed`) and the one it is in, and its new
 * assignee's line. A move that changed nothing says nothing.
 */
export async function publishAssignmentMoved(move: MovedConversation): Promise<void> {
  if (!move.changed) return;
  // This process's audiences read the conversation again: its new assignee is
  // let into the desk topic at once.
  forgetConversationAccess(move.conversationId);
  await deliverBestEffort("assignment", async () => {
    const s = await findConversationSnapshot(move.conversationId);
    if (!s) return [];
    const by = move.by === "system" ? null : move.by.userId;
    const { from, to } = move;
    const said: Said[] = [deskConversation(s)];
    if (from.assigneeId && from.assigneeId !== to.assigneeId) {
      said.push(agentMoved(s.organizationId, from.assigneeId, "unassigned", s.id, by));
    }
    if (to.assigneeId && to.assigneeId !== from.assigneeId) {
      said.push(agentMoved(s.organizationId, to.assigneeId, "assigned", s.id, by));
    }
    if (from.departmentId !== s.departmentId) {
      said.push(queueRemoved(s.organizationId, from.departmentId, s.id));
    }
    said.push(...summaries(s));
    return said;
  });
}

/** A ticket's status move, as the write that made it knows it. */
export interface TicketMove {
  from: HelpdeskTicketStatus;
  to: HelpdeskTicketStatus;
}

/**
 * Why the ticket may have changed: an operator's write, with the status move
 * it made (or null: a priority, a subject, a note that moved nothing), or the
 * requester's own act (a reply, a solve).
 */
export type TicketChange = TicketMove | null | "requester";

/**
 * The status move an operator's write recorded on the thread, read from its
 * internal `ticket_status` EVENT message; null when there is none.
 */
export function moveOf(message: { event: unknown } | null): TicketMove | null {
  const event = message?.event as { type?: unknown; from?: unknown; to?: unknown } | null;
  if (event?.type !== "ticket_status") return null;
  return { from: event.from as HelpdeskTicketStatus, to: event.to as HelpdeskTicketStatus };
}

/**
 * The ticket's status or priority may have moved (after C4's `applyTicketEvent`
 * committed in the caller's transaction): `desk.ticket`, the conversation's
 * lines in its queue and its assignee's list, and, only when the requester is
 * shown the change, `thread.ticket`. 🔒 An operator's work that leaves the
 * requester's category where it was says nothing on their topic.
 */
export async function publishTicketChanged(
  conversationId: string,
  change: TicketChange,
): Promise<void> {
  await deliverBestEffort("ticket", async () => {
    const s = await findConversationSnapshot(conversationId);
    if (!s?.ticket) return [];
    const toRequester = change === "requester" || (change !== null && requesterSeesMove(change));
    return [...deskTicket(s), ...(toRequester ? threadTicket(s) : []), ...summaries(s)];
  });
}

/**
 * The conversation's own fields changed (the desk's `PATCH`: its tags):
 * `desk.conversation`, and its lines in its queue and its assignee's list.
 */
export async function publishConversationChanged(conversationId: string): Promise<void> {
  await deliverBestEffort("conversation", async () => {
    const s = await findConversationSnapshot(conversationId);
    if (!s) return [];
    return [deskConversation(s), ...summaries(s)];
  });
}
