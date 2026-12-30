import {
  gatewayChargesOf,
  heldMinorOf,
  heldPastTotal,
  isRefundableCharge,
  moneyByHand,
  type ChargedOrder,
} from "./money-by-hand.js";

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
  const { owedCents, refundableCents } = settlementOf(order);
  if (refundableCents === 0) return { owedCents, refundableCents, gatewayRefundableCents: 0 };
  const hand = await moneyByHand(order.id);
  const charges = await gatewayChargesOf(order, hand);
  const sum = (held: typeof charges) => held.reduce((total, one) => total + one.heldMinor, 0);
  // An order older than both records says what it received itself.
  const held = hand.heldMinor + sum(charges) || (await heldMinorOf(order));
  const over = await heldPastTotal(order, held);
  // Store credit above the total is of neither: no payment holds it.
  const ofCredit = Math.max(0, order.walletAppliedCents - order.totalCents);
  return {
    owedCents,
    refundableCents: order.paidAt ? Math.min(refundableCents, over + ofCredit) : refundableCents,
    gatewayRefundableCents: Math.min(over, sum(charges.filter(isRefundableCharge))),
  };
}
