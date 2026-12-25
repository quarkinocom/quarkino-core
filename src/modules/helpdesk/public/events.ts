import { defineDomainEvent } from "../../../services/events/define.js";

/**
 * The facts the helpdesk states (#182 C11, D-011 §9.3), on the domain bus and
 * so to webhooks (`docs/webhooks.md`). Each is written in the transaction that
 * makes it true, by the one service that writes the fact, so every path that
 * opens a ticket, moves it, assigns it or appends to it states it.
 *
 * 🔒 A payload is ids, the organisation, a ticket's number and statuses: never
 * the requester's name, address or words, nor a ticket's subject (their own
 * words, classed personal). A receiver reads more with credentials of its own.
 * Every payload names its `organizationId`, so a receiver acting for one
 * organisation drops the others' (a subscription is the instance's).
 *
 * The design's `helpdesk.ticket.status_changed` is `statusChanged` here: an
 * event key's subject and fact are camel case (`commerce.order.stateChanged`).
 * `helpdesk.conversation.created` waits for the first conversation that is not
 * a ticket (the chat, #183): today every conversation opens with its ticket,
 * which `helpdesk.ticket.created` states. The chat's and CSAT's events come
 * with them.
 */

const ID = { type: "string", minLength: 1, maxLength: 64 } as const;
const STATUS = {
  type: "string",
  enum: ["NEW", "OPEN", "PENDING", "ON_HOLD", "SOLVED", "CLOSED"],
} as const;
const NUMBER = { type: "integer", minimum: 1, maximum: 2_147_483_647 } as const;

export interface TicketCreatedPayload {
  readonly conversationId: string;
  readonly organizationId: string;
  readonly number: number;
  readonly status: string;
  readonly priority: string;
}

/** A ticket was opened: by a requester, a guest, a form, or an operator on someone's behalf. */
export const TICKET_CREATED = defineDomainEvent<TicketCreatedPayload>({
  key: "helpdesk.ticket.created",
  since: "1.0.0",
  contractTest: "test/integration/helpdesk-domain-events.test.ts",
  description:
    "A helpdesk ticket was opened, numbered in its organisation, with the conversation it is on.",
  schema: {
    type: "object",
    required: ["conversationId", "organizationId", "number", "status", "priority"],
    additionalProperties: false,
    properties: {
      conversationId: ID,
      organizationId: ID,
      number: NUMBER,
      status: STATUS,
      priority: { type: "string", enum: ["LOW", "NORMAL", "HIGH", "URGENT"] },
    },
  },
});

export interface TicketStatusChangedPayload {
  readonly conversationId: string;
  readonly organizationId: string;
  readonly number: number;
  readonly from: string;
  readonly to: string;
}

/** A ticket's status moved: by an operator, the requester, or the timed sweeps. */
export const TICKET_STATUS_CHANGED = defineDomainEvent<TicketStatusChangedPayload>({
  key: "helpdesk.ticket.statusChanged",
  since: "1.0.0",
  contractTest: "test/integration/helpdesk-domain-events.test.ts",
  description:
    "A helpdesk ticket's status moved (an operator, the requester's answer or solve, or the auto-solve and auto-close sweeps).",
  schema: {
    type: "object",
    required: ["conversationId", "organizationId", "number", "from", "to"],
    additionalProperties: false,
    properties: {
      conversationId: ID,
      organizationId: ID,
      number: NUMBER,
      from: STATUS,
      to: STATUS,
    },
  },
});

export interface TicketAssignedPayload {
  readonly conversationId: string;
  readonly organizationId: string;
  /** The operator who now owns it, or null: back in its team's queue. */
  readonly assigneeId: string | null;
  /** The team it is routed to, or null for none. */
  readonly departmentId: string | null;
}

/** A ticket's owner or team changed: a claim, an assignment, a transfer, a release. */
export const TICKET_ASSIGNED = defineDomainEvent<TicketAssignedPayload>({
  key: "helpdesk.ticket.assigned",
  since: "1.0.0",
  contractTest: "test/integration/helpdesk-domain-events.test.ts",
  description:
    "A helpdesk ticket's owner or team changed: claimed, assigned, transferred, routed or given back.",
  schema: {
    type: "object",
    required: ["conversationId", "organizationId", "assigneeId", "departmentId"],
    additionalProperties: false,
    properties: {
      conversationId: ID,
      organizationId: ID,
      assigneeId: { type: ["string", "null"], minLength: 1, maxLength: 64 },
      departmentId: { type: ["string", "null"], minLength: 1, maxLength: 64 },
    },
  },
});

export interface MessageCreatedPayload {
  readonly conversationId: string;
  readonly organizationId: string;
  readonly messageId: string;
  /** Its place among what the requester sees. */
  readonly publicSeq: number;
  readonly authorType: string;
  readonly kind: string;
}

/**
 * A PUBLIC message was added to a conversation. Never a note: an internal
 * message is the organisation's, and no subscription is scoped to see one.
 */
export const MESSAGE_CREATED = defineDomainEvent<MessageCreatedPayload>({
  key: "helpdesk.message.created",
  since: "1.0.0",
  contractTest: "test/integration/helpdesk-domain-events.test.ts",
  description:
    "A message the requester sees was added to a helpdesk conversation (never an internal note).",
  schema: {
    type: "object",
    required: ["conversationId", "organizationId", "messageId", "publicSeq", "authorType", "kind"],
    additionalProperties: false,
    properties: {
      conversationId: ID,
      organizationId: ID,
      messageId: ID,
      publicSeq: NUMBER,
      authorType: { type: "string", enum: ["REQUESTER", "AGENT", "SYSTEM", "INTEGRATION"] },
      kind: { type: "string", enum: ["TEXT", "EVENT"] },
    },
  },
});

export const HELPDESK_DOMAIN_EVENTS = [
  TICKET_CREATED,
  TICKET_STATUS_CHANGED,
  TICKET_ASSIGNED,
  MESSAGE_CREATED,
] as const;
