import type { HelpdeskTicketStatus } from "../../../generated/prisma/enums.js";
import { findConversationSnapshot } from "../../../repositories/helpdesk/realtime.repository.js";
import { logger } from "../../../lib/logger.js";
import { realtimeApi } from "../../../modules/kernel/public/realtime.js";
import type { HelpdeskMessageRow } from "../../../repositories/helpdesk/message.repository.js";
import { forgetConversationAccess } from "./audiences.js";
import {
  agentMoved,
  deliverBestEffort,
  deskConversation,
  deskMessage,
  deskTicket,
  deskTopic,
  queueRemoved,
  requesterSeesMove,
  summaries,
  threadMessage,
  threadTicket,
  threadTopic,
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

/** The move C4's `applyTicketEvent` made, or null where the status stayed. */
export function moveOf(result: {
  kind: string;
  from: HelpdeskTicketStatus;
  t?: { to: HelpdeskTicketStatus };
}): TicketMove | null {
  return result.kind === "change" && result.t ? { from: result.from, to: result.t.to } : null;
}

/**
 * What a write did to a ticket: the status move it made (null for none), and
 * whether it changed one of the ticket's own fields (its priority, its subject).
 */
export interface TicketChange {
  moved: TicketMove | null;
  fields?: boolean;
}

/**
 * The ticket changed (after C4's `applyTicketEvent` committed in the caller's
 * transaction): `desk.ticket`, and the conversation's lines in its queue and
 * its assignee's list. `thread.ticket` only when the status the requester is
 * shown moved. 🔒 A write that moved nothing says nothing: a note, a reply that
 * leaves the status where it was, a requester's reply to a ticket already open.
 */
export async function publishTicketChanged(
  conversationId: string,
  change: TicketChange,
): Promise<void> {
  const { moved } = change;
  if (!moved && !change.fields) return;
  await deliverBestEffort("ticket", async () => {
    const s = await findConversationSnapshot(conversationId);
    if (!s?.ticket) return [];
    const toRequester = moved !== null && requesterSeesMove(moved);
    return [...deskTicket(s), ...(toRequester ? threadTicket(s) : []), ...summaries(s)];
  });
}

/**
 * A message changed after it was said (a note's edit, a redaction):
 * `desk.message_updated`, and, for a public one, `thread.message_updated` in
 * the requester's shape (a redacted one with no body, as REST shows it).
 *
 * 🔒 A redaction first takes the message's earlier events out of both
 * topics' logs (`realtimeApi.forget`), so a reader who comes back with an
 * old cursor is never handed the text again. That runs whether or not the
 * layer is switched on now: the log may hold the text from before. A socket
 * that already received the text keeps it; that cannot be undone.
 */
export async function publishMessageUpdated(
  message: HelpdeskMessageRow,
  organizationId: string,
): Promise<void> {
  if (message.redactedAt !== null) await forgetMessage(message.conversationId, message.id);
  await deliverBestEffort("message_updated", async () => {
    const said: Said[] = [updated(await deskMessage(message))];
    const thread = await threadMessage(message, organizationId);
    if (thread) said.push(updated(thread));
    if (message.redactedAt !== null) {
      const s = await findConversationSnapshot(message.conversationId);
      if (s) said.push(...summaries(s));
    }
    return said;
  });
}

const updated = (said: Said): Said => ({ ...said, name: "message_updated" });

/** The events that carry one message, on its desk and thread topics, taken out of their logs. */
async function forgetMessage(conversationId: string, messageId: string): Promise<void> {
  for (const topic of [deskTopic(conversationId), threadTopic(conversationId)]) {
    try {
      const { events } = await realtimeApi.read(topic, { limit: FORGET_READ_LIMIT });
      const offsets = events
        .filter(
          (e) =>
            (e.name === "message" || e.name === "message_updated") &&
            (e.data as { id?: unknown } | null)?.id === messageId,
        )
        .map((e) => e.offset);
      await realtimeApi.forget(topic, offsets);
    } catch (error) {
      // The redaction stands; its text may still be in this topic's log until
      // the log's own retention ends it (24 h).
      logger.warn(
        { err: error, topic, messageId },
        "helpdesk realtime: a redacted message could not be taken out of the log",
      );
    }
  }
}

/** Every kind's log is at most this long, so one read sees all of it. */
const FORGET_READ_LIMIT = 1_000;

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
