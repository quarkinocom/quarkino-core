import { heldByWhom, heldMinorOf, heldPastTotal, type ChargedOrder } from "./money-by-hand.js";

/**
 * What an edit has left owing, in each direction.
 *
 * DERIVED, both of them (AC2/AC3). There is no column for "owed" and none for
 * "refundable", which is what makes "no edit moves money implicitly" a property
 * of the shape rather than a rule somebody has to keep following: an edit
 * changes the total, and these two numbers change with it. Issuing the refund
 * or taking the extra payment remains a separate, explicit act.
 */
export interface OrderSettlement {
  owedCents: number;
  /** Received past what the order costs now, by hand and at a gateway, and not given back. */
  refundableCents: number;
  /** What of it a gateway holds: `POST /admin/orders/{id}/payments/excess-refund` gives it back. */
  gatewayRefundableCents: number;
  /** The rest, which a person gives back: `POST /admin/orders/{id}/payments/returns` records it. */
  handReturnableCents: number;
}

export function settlementOf(order: {
  totalCents: number;
  walletAppliedCents: number;
  paidCents: number;
}): Pick<OrderSettlement, "owedCents" | "refundableCents"> {
  const payable = order.totalCents - order.walletAppliedCents;
  return {
    owedCents: Math.max(0, payable - order.paidCents),
    refundableCents: Math.max(0, order.paidCents - payable),
  };
}

/**
 * {@link settlementOf} from the record of the payments. `paidCents` goes on
 * saying what was received once the excess of a card payment has gone back, so
 * what is refundable is never more than what is still held past the total.
 */
export async function settlementOfOrder(order: ChargedOrder): Promise<OrderSettlement> {
  const { owedCents: short, refundableCents } = settlementOf(order);
  // `paidCents` falls with what a person gave back. An order that says it is paid, or
  // refunded, asks nobody for that again: only a changed total makes it owe.
  const owedCents = ["PAID", "REFUNDED"].includes(order.paymentStatus) ? 0 : short;
  if (refundableCents === 0) {
    return { owedCents, refundableCents, gatewayRefundableCents: 0, handReturnableCents: 0 };
  }
  const { byPersonMinor, byGatewayMinor } = await heldByWhom(order);
  // An order older than both records says what it received itself.
  const held = byPersonMinor + byGatewayMinor || (await heldMinorOf(order));
  const over = await heldPastTotal(order, held);
  // Store credit above the total is of neither: no payment holds it.
  const ofCredit = Math.max(0, order.walletAppliedCents - order.totalCents);
  const gatewayRefundableCents = Math.min(over, byGatewayMinor);
  // A deposit past the total of an order not settled yet is a person's to return too.
  const overOfPerson = order.paidAt ? over - gatewayRefundableCents : refundableCents;
  return {
    owedCents,
    refundableCents: order.paidAt ? Math.min(refundableCents, over + ofCredit) : refundableCents,
    gatewayRefundableCents,
    handReturnableCents: Math.min(overOfPerson, byPersonMinor),
  };
}
