/**
 * What a CUSTOMER may see of an order's timeline (M50 T50.8, #229).
 *
 * ## Adding a line to this file is a disclosure decision
 *
 * Not a configuration change, not a label tweak — a decision that a fact the
 * shop records about an order may be read by the person who placed it. Whoever
 * adds one is answering "would we be content for this customer to read this,
 * in a dispute, on a screenshot". If the answer needs thinking about, the
 * answer is no.
 *
 * ## An ALLOW-LIST, and the direction is the whole design (#229 AC 2)
 *
 * A denylist would be shorter and would be wrong in one specific way: a
 * milestone that adds an internal event next year would make it customer-facing
 * by DEFAULT, and nobody would notice until it was on a screenshot. Every
 * entry here had to be written by somebody; anything nobody wrote is invisible.
 *
 * `test/integration/order-tracker.test.ts` proves it by registering an event
 * kind that has never existed and asserting it does not surface. That test is
 * the one that can tell an allow-list from a denylist — a denylist passes every
 * test written against events that exist, and fails only against one that does
 * not.
 *
 * ## Keyed on `(kind, type)`, like the registry it filters
 *
 * Not on the adapter's bare `OrderEvent.type`. The workflow graph is DATA — an
 * owner adds a state through the panel and its key becomes an event type — so a
 * filter keyed on the type alone would let a state nobody reviewed surface the
 * moment somebody named it. Under `(kind, type)` a new workflow state arrives
 * as `workflow.<key>`, matches nothing, and stays invisible until a person adds
 * it here.
 *
 * ## The label comes from HERE, never from the row (#229 AC 3, AC 10)
 *
 * `OrderEvent.message` is free text an operator wrote — "customer sounded
 * annoyed, refunded to keep the peace" is a real shape of note. The projection
 * renders `labelKey` through the catalogue in the customer's locale and never
 * touches the stored message, so there is no path by which an operator's words
 * reach the person they are about.
 */

/** One event kind a customer may be shown, and the copy it renders as. */
export interface CustomerVisibleEntry {
  /** The family, as the timeline reports it: `workflow`, `fulfilment`, `claim`. */
  readonly kind: string;
  /** The event within it. */
  readonly type: string;
  /** The catalogue key. Customer wording, not the operator's. */
  readonly labelKey: string;
}

/**
 * The order tracker's vocabulary.
 *
 * Grouped by where the fact comes from, because the three groups have different
 * risks: the workflow's are keys an owner can add to, fulfilment's are recorded
 * by hand, and the claim's are derived from timestamps rather than from events.
 */
const CUSTOMER_VISIBLE_ORDER: readonly CustomerVisibleEntry[] = [
  // --- the workflow, through the `order_event` adapter ----------------------
  //
  // `draft` is deliberately absent: a draft is an order an operator is still
  // composing for somebody on the phone, and the customer has not agreed to it
  // yet. It is also the one state that can be ABANDONED, and "your order was
  // abandoned" is not a fact about anything the customer did.
  { kind: "workflow", type: "created", labelKey: "order_tracker.created" },
  { kind: "workflow", type: "pending_payment", labelKey: "order_tracker.pending_payment" },
  { kind: "workflow", type: "paid", labelKey: "order_tracker.paid" },
  { kind: "workflow", type: "payment_failed", labelKey: "order_tracker.payment_failed" },
  {
    kind: "workflow",
    type: "payment_receipt_submitted",
    labelKey: "order_tracker.payment_receipt_submitted",
  },
  { kind: "workflow", type: "handed_to_courier", labelKey: "order_tracker.handed_to_courier" },
  { kind: "workflow", type: "shipped", labelKey: "order_tracker.shipped" },
  { kind: "workflow", type: "out_for_delivery", labelKey: "order_tracker.out_for_delivery" },
  { kind: "workflow", type: "delivered", labelKey: "order_tracker.delivered" },
  { kind: "workflow", type: "cancelled", labelKey: "order_tracker.cancelled" },
  { kind: "workflow", type: "refunded", labelKey: "order_tracker.refunded" },

  // --- recorded by hand, through the timeline's own nodes -------------------
  //
  // `note.recorded` is deliberately absent, and it is the entry this whole
  // mechanism exists for: an operator's note is written for colleagues.
  { kind: "fulfilment", type: "packed", labelKey: "order_tracker.packed" },
  {
    kind: "fulfilment",
    type: "handed_to_courier",
    labelKey: "order_tracker.handed_to_courier",
  },

  // --- returns (#229 AC 4) ---------------------------------------------------
  //
  // A claim keeps no event log of its own — it records `raisedAt`, `receivedAt`
  // and `resolvedAt` and its current state — so these three are derived from
  // those timestamps rather than read from a table. They still pass through
  // this list, so the projection has exactly one gate and not two.
  { kind: "claim", type: "raised", labelKey: "order_tracker.claim_raised" },
  { kind: "claim", type: "received", labelKey: "order_tracker.claim_received" },
  { kind: "claim", type: "resolved", labelKey: "order_tracker.claim_resolved" },
];

export const CUSTOMER_VISIBLE_ORDER_ENTRIES = CUSTOMER_VISIBLE_ORDER;

const BY_KEY = new Map(
  CUSTOMER_VISIBLE_ORDER.map((entry) => [`${entry.kind}.${entry.type}`, entry]),
);

/**
 * The declaration for one `(kind, type)`, or `undefined` when nobody declared it.
 *
 * `undefined` is the answer for everything that is not on the list, including
 * kinds that do not exist yet. A caller must treat it as "do not show", which
 * is why this returns the entry rather than a boolean: there is nothing to
 * render without a `labelKey`, so a caller cannot accidentally show an
 * undeclared event with a fallback label.
 */
export function customerVisibleOrderEntry(
  kind: string,
  type: string,
): CustomerVisibleEntry | undefined {
  return BY_KEY.get(`${kind}.${type}`);
}
