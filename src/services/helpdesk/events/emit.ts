import type { Prisma } from "../../../generated/prisma/client.js";
import type { HelpdeskTicketStatus } from "../../../generated/prisma/enums.js";
import { hasTicket } from "../../../repositories/helpdesk/domain-events.repository.js";
import { emit } from "../../events/emit.js";
import {
  MESSAGE_CREATED,
  TICKET_ASSIGNED,
  TICKET_CREATED,
  TICKET_STATUS_CHANGED,
} from "../../../modules/helpdesk/public/events.js";

/**
 * The helpdesk's domain events, stated (#182 C11, D-011 §9.3): one line in
 * the service that writes each fact, inside its transaction, so the event
 * commits or rolls back with it (`services/events/emit.ts`). What each carries
 * is in `modules/helpdesk/public/events.ts`.
 */

/** What an emit needs of a transaction: the outbox, nothing wider. */
type OutboxTx = Pick<Prisma.TransactionClient, "domainEventOutbox">;
const asTx = (tx: OutboxTx) => tx as Prisma.TransactionClient;

/** `helpdesk.ticket.created`, in `openTicket`'s transaction. */
export function stateTicketCreated(
  tx: OutboxTx,
  ticket: {
    conversationId: string;
    organizationId: string;
    number: number;
    status: HelpdeskTicketStatus;
    priority: string;
  },
): Promise<void> {
  return emit(asTx(tx), TICKET_CREATED, {
    conversationId: ticket.conversationId,
    organizationId: ticket.organizationId,
    number: ticket.number,
    status: ticket.status,
    priority: ticket.priority,
  });
}

/** `helpdesk.ticket.statusChanged`, in `applyTicketEvent`'s transaction, for a move only. */
export function stateTicketStatusChanged(
  tx: OutboxTx,
  ticket: { conversationId: string; organizationId: string; number: number },
  from: HelpdeskTicketStatus,
  to: HelpdeskTicketStatus,
): Promise<void> {
  return emit(asTx(tx), TICKET_STATUS_CHANGED, {
    conversationId: ticket.conversationId,
    organizationId: ticket.organizationId,
    number: ticket.number,
    from,
    to,
  });
}

/**
 * `helpdesk.ticket.assigned`, in an assignment's transaction, for a move that
 * changed something, where the conversation is a ticket (a chat's assignment
 * is the chat's own event, with the chat).
 */
export async function stateTicketAssigned(
  tx: OutboxTx & Pick<Prisma.TransactionClient, "helpdeskTicket">,
  move: {
    conversationId: string;
    organizationId: string;
    assigneeId: string | null;
    departmentId: string | null;
  },
): Promise<void> {
  if (!(await hasTicket(tx, move.organizationId, move.conversationId))) return;
  await emit(asTx(tx), TICKET_ASSIGNED, {
    conversationId: move.conversationId,
    organizationId: move.organizationId,
    assigneeId: move.assigneeId,
    departmentId: move.departmentId,
  });
}

/** `helpdesk.message.created`, in the append's transaction, for a PUBLIC message only. */
export async function stateMessageCreated(
  tx: OutboxTx,
  organizationId: string,
  message: {
    id: string;
    conversationId: string;
    visibility: string;
    publicSeq: number | null;
    authorType: string;
    kind: string;
  },
): Promise<void> {
  if (message.visibility !== "PUBLIC" || message.publicSeq === null) return;
  await emit(asTx(tx), MESSAGE_CREATED, {
    conversationId: message.conversationId,
    organizationId,
    messageId: message.id,
    publicSeq: message.publicSeq,
    authorType: message.authorType,
    kind: message.kind,
  });
}
