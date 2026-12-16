import { defineDomainEvent } from "../../../services/events/define.js";

/**
 * The facts commerce states (M76 T76.3). Part of commerce's public entry: a
 * module imports an event from here to type its handler, and nothing else.
 */

const ID = { type: "string", minLength: 1, maxLength: 64 } as const;
const KEY = { type: "string", minLength: 1, maxLength: 100 } as const;

export interface OrderPlacedPayload {
  readonly orderId: string;
  readonly organizationId: string;
}

/**
 * An order was created, at checkout or by the order desk. Written with the
 * order and its lines. It says nothing of payment: that is a state, and a move
 * into it is `commerce.order.stateChanged`.
 */
export const ORDER_PLACED = defineDomainEvent<OrderPlacedPayload>({
  key: "commerce.order.placed",
  since: "1.0.0",
  contractTest: "test/integration/domain-event-emitters.test.ts",
  description: "An order was created, at checkout or by the order desk.",
  schema: {
    type: "object",
    required: ["orderId", "organizationId"],
    additionalProperties: false,
    properties: { orderId: ID, organizationId: ID },
  },
});

export interface OrderStateChangedPayload {
  readonly orderId: string;
  readonly organizationId: string;
  /** The workflow transition that moved it. */
  readonly transition: string;
  readonly from: string;
  readonly to: string;
}

/**
 * An order moved from one workflow state to another. Written with the move and
 * its effects, so a transition whose effect failed states nothing.
 */
export const ORDER_STATE_CHANGED = defineDomainEvent<OrderStateChangedPayload>({
  key: "commerce.order.stateChanged",
  since: "1.0.0",
  contractTest: "test/integration/domain-event-emitters.test.ts",
  description: "An order moved from one workflow state to another.",
  schema: {
    type: "object",
    required: ["orderId", "organizationId", "transition", "from", "to"],
    additionalProperties: false,
    properties: { orderId: ID, organizationId: ID, transition: KEY, from: KEY, to: KEY },
  },
});
