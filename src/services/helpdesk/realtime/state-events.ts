import { findConversationSnapshot } from "../../../repositories/helpdesk/realtime.repository.js";
import { forgetConversationAccess } from "./audiences.js";
import {
  agentMoved,
  deliverBestEffort,
  deskConversation,
  queueRemoved,
  summaries,
  ticketEvents,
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

/**
 * The ticket's status or priority may have moved (after C4's `applyTicketEvent`
 * committed in the caller's transaction): `desk.ticket` and `thread.ticket`,
 * and the conversation's lines in its queue and its assignee's list.
 */
export async function publishTicketChanged(conversationId: string): Promise<void> {
  await deliverBestEffort("ticket", async () => {
    const s = await findConversationSnapshot(conversationId);
    if (!s?.ticket) return [];
    return [...ticketEvents(s), ...summaries(s)];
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
