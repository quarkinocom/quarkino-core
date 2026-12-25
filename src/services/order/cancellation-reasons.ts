import type { OrderWithDetail } from "../../repositories/order/order.repository.js";

/** `SUPERSEDED_REASON` in `checkout/supersede.ts`, which imports the workflow; not imported here. */
const SUPERSEDED_REASON = "superseded";

/**
 * Why an order was cancelled, as its customer is told (`cancellation` on the
 * customer's order).
 *
 * A ready reason from this catalogue, translated, and never what anybody
 * typed: an operator's `reason` is a note for colleagues (F-065), and a
 * customer's own words are theirs already. An operator may name one of these
 * when cancelling (`cancellationReasonKey`); otherwise it is read from who
 * cancelled and how. A small fixed catalogue, as the claim reasons began:
 * each needs a sentence in every language, and a shop that wants another adds
 * it here with its messages.
 */
export const ORDER_CANCELLATION_REASONS = [
  "customer_request",
  "out_of_stock",
  "payment_not_received",
  "superseded",
  "shop_decision",
] as const;
export type OrderCancellationReason = (typeof ORDER_CANCELLATION_REASONS)[number];

/** Who cancelled, as the customer is told: themselves, the shop, or the system. */
export type CancelledBy = "customer" | "shop" | "system";

export interface OrderCancellation {
  by: CancelledBy;
  at: string;
  reasonKey: OrderCancellationReason;
}

/** The message key of a reason's sentence. */
export const cancellationReasonMessageKey = (key: OrderCancellationReason) =>
  `order.cancellation_reason.${key}`;

const isReason = (value: unknown): value is OrderCancellationReason =>
  typeof value === "string" && (ORDER_CANCELLATION_REASONS as readonly string[]).includes(value);

/** The timed move that gives up an order nobody paid. */
const EXPIRE_UNPAID = "expire_unpaid";

/**
 * The cancellation of an order that was cancelled, from its own record: when
 * (`cancelledAt`), and who and why from the timeline entry that moved it
 * there. Null for an order that was not cancelled.
 *
 * Who: the entry's actor, a customer, an operator or admin (the shop), or the
 * system. Why: the key the operator named, else `superseded` for an order a new
 * checkout replaced, `payment_not_received` for one the workflow gave up
 * unpaid, `customer_request` for the customer's own, `shop_decision` for any
 * other the shop made. An order with no such entry (cancelled before the
 * timeline recorded actors) is the shop's.
 */
export function cancellationOf(
  order: Pick<OrderWithDetail, "cancelledAt" | "cancelReason" | "events">,
  /** The keys of the workflow's states of the CANCELLED group. */
  cancelledStates: ReadonlySet<string>,
): OrderCancellation | null {
  if (!order.cancelledAt) return null;
  const entry = [...order.events].reverse().find((event) => cancelledStates.has(event.type));
  const meta = entry ? metadataOf(entry) : {};
  const by: CancelledBy =
    meta.actor === "customer" ? "customer" : meta.actor === "system" ? "system" : "shop";
  const reasonKey: OrderCancellationReason = isReason(meta.cancellationReasonKey)
    ? meta.cancellationReasonKey
    : order.cancelReason === SUPERSEDED_REASON
      ? "superseded"
      : meta.transition === EXPIRE_UNPAID || by === "system"
        ? "payment_not_received"
        : by === "customer"
          ? "customer_request"
          : "shop_decision";
  return { by, at: order.cancelledAt.toISOString(), reasonKey };
}

function metadataOf(event: { metadata: unknown }): Record<string, unknown> {
  return event.metadata && typeof event.metadata === "object"
    ? (event.metadata as Record<string, unknown>)
    : {};
}
