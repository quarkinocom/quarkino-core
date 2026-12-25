import type { Prisma } from "../../../generated/prisma/client.js";
import type { HelpdeskTicketStatus } from "../../../generated/prisma/enums.js";
import * as tickets from "../../../repositories/helpdesk/ticket.repository.js";
import { stateTicketCreated, stateTicketStatusChanged } from "../events/emit.js";
import { nextStatus, type StatusOutcome, type TicketEvent } from "./ticket-status.js";

/**
 * Opening a ticket and moving its status (D-011 §4.3, #182 C4). Both run in
 * the caller's transaction: C5 and C6 open a ticket with the conversation and
 * its first message, and move its status with the message or the action that
 * moves it, so either all of it lands or none of it does.
 *
 * The number comes from the helpdesk's own counter, `HelpdeskCounter`. The
 * `numbering` service (`src/services/numbering/`) solves the same "never
 * burned, never reused" problem for fiscal documents, but its series are
 * instance-wide rows (`NumberingSeries`, commerce's table, keyed by a global
 * `key` and declared by a seed) and the helpdesk does not depend on commerce.
 * A per-organisation row made on first use fits, and is one statement.
 */

export interface OpenTicketInput {
  conversationId: string;
  /** The conversation's organisation; a different one is a caller's bug and is refused. */
  organizationId: string;
  /** Up to 250 characters; the caller has validated it. */
  subject: string;
  priority?: "LOW" | "NORMAL" | "HIGH" | "URGENT";
  /** What it was opened from (`form_submission`, `order`, `case`, `chat`) and its id. */
  source?: { type: string; id: string };
}

/**
 * Open the conversation's ticket, numbered next in its organisation.
 *
 * A conversation that already has a ticket is refused by the database (the
 * ticket's primary key is the conversation), which aborts the transaction: so
 * is the number it took, which goes back with the rollback.
 */
export async function openTicket(tx: Prisma.TransactionClient, input: OpenTicketInput) {
  const { organizationId } = input;
  if (!(await tickets.conversationIsInOrganization(tx, input.conversationId, organizationId))) {
    throw new Error(
      `openTicket: conversation ${input.conversationId} is not in organisation ${input.organizationId}.`,
    );
  }
  const number = await tickets.takeTicketNumber(tx, organizationId);
  const ticket = await tickets.insertTicket(tx, {
    conversationId: input.conversationId,
    organizationId,
    number,
    subject: input.subject,
    ...(input.priority ? { priority: input.priority } : {}),
    ...(input.source ? { sourceType: input.source.type, sourceId: input.source.id } : {}),
  });
  // #182 C11: `helpdesk.ticket.created`, with it.
  await stateTicketCreated(tx, ticket);
  return ticket;
}

export type TicketRow = Awaited<ReturnType<typeof tickets.findTicket>>;

/** What an event did to a ticket: the machine's outcome, and the row as it now stands. */
export type TicketEventResult = StatusOutcome & {
  ticket: TicketRow;
  /** The status the ticket had before the event. */
  from: HelpdeskTicketStatus;
};

/**
 * Apply an event to the conversation's ticket: lock the row, ask the machine,
 * write what it decides. Null when the conversation has no ticket.
 *
 * A `refused` event writes nothing. An operator's public reply also records
 * the ticket's first response, once, whatever it does to the status.
 */
export async function applyTicketEvent(
  tx: Prisma.TransactionClient,
  conversationId: string,
  event: TicketEvent,
  now: Date = new Date(),
): Promise<TicketEventResult | null> {
  const current = await tickets.lockTicket(tx, conversationId);
  if (!current) return null;
  const outcome = nextStatus(current.status, event);
  if (outcome.kind === "refused") {
    return {
      ...outcome,
      ticket: await tickets.findTicket(tx, conversationId),
      from: current.status,
    };
  }

  const data: Prisma.HelpdeskTicketUpdateInput = {};
  if (event.type === "agent_replied" && current.firstResponseAt === null) {
    data.firstResponseAt = now;
  }
  if (outcome.kind === "change") {
    const { t } = outcome;
    data.status = t.to;
    if (t.solvedAt === "set") data.solvedAt = now;
    if (t.solvedAt === "clear") data.solvedAt = null;
    if (t.closedAt === "set") data.closedAt = now;
    if (t.reopened) data.reopenCount = { increment: 1 };
  }
  if (outcome.kind === "change" && outcome.t.to === "CLOSED") {
    await tickets.closeConversation(tx, conversationId, now);
  }
  const ticket =
    Object.keys(data).length > 0
      ? await tickets.updateTicket(tx, conversationId, data)
      : await tickets.findTicket(tx, conversationId);
  // #182 C11: `helpdesk.ticket.statusChanged`, with the move.
  if (outcome.kind === "change" && ticket) {
    await stateTicketStatusChanged(tx, ticket, current.status, outcome.t.to);
  }
  return { ...outcome, ticket, from: current.status };
}

/**
 * Close a conversation whose requester is erased (#182 C12, D-011 §4.8), in
 * the erasure's transaction: its ticket moves to CLOSED from wherever it stands
 * (`requester_erased`), which closes the conversation with it; a conversation
 * with no ticket (a chat whose sessions the caller has ended) is closed here.
 * The caller passes only an open conversation, so `closedAt`, the retention
 * clock, is written once. Null where there is no ticket.
 */
export async function closeOnRequesterErasure(
  tx: Prisma.TransactionClient,
  conversationId: string,
  now: Date = new Date(),
): Promise<TicketEventResult | null> {
  const result = await applyTicketEvent(tx, conversationId, { type: "requester_erased" }, now);
  if (result === null) await tickets.closeConversation(tx, conversationId, now);
  return result;
}
