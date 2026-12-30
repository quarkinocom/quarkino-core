import {
  appendOrderEvent,
  findOrderInOrganization,
} from "../../repositories/order/order.repository.js";
import { ConflictError, NotFoundError } from "../../utils/app-error.js";
import type { OrgReach } from "../authz/org-reach.js";
import { refundOrderPayment } from "./refund-claim.js";
import { settlementOfOrder, type OrderSettlement } from "./order-settlement.js";
import { assertTransitionPermitted } from "./workflow/transition.service.js";
import type { TransitionActor } from "./workflow/types.js";

/**
 * Gives back, through the gateway, what an order holds past its total (#79): it
 * was paid by card, and an edit then brought the total down. The order is not
 * refunded by it: it stays paid, in its state, with its stock and its invoice to
 * come, and the sale's figures do not move (`pastTotalMinor`).
 *
 * Shopify's edit does the same: a lower total leaves the order with an amount to
 * refund, and refunding it is an act of its own
 * (https://help.shopify.com/en/manual/fulfillment/managing-orders/editing-orders).
 *
 * The amount is not the caller's to say. It is worked out under the order's lock
 * with the claim, so two operators, or one who presses twice, send it once.
 */
export async function refundOrderExcess(
  orderId: string,
  reach: OrgReach,
  actor: Extract<TransitionActor, { kind: "admin" }>,
): Promise<{ amountCents: number; status: string; settlement: OrderSettlement }> {
  const order = await findOrderInOrganization(orderId, reach);
  if (!order) throw new NotFoundError({ messageKey: "order.not_found" });
  // Whoever may refund the order may give back a part of it, and nobody else.
  await assertTransitionPermitted(order.stateKey, "refunded", actor);

  const claim = await refundOrderPayment(orderId, undefined, { excessOnly: true });
  if (!claim) throw new ConflictError({ messageKey: "order_payment.no_excess_held" });
  const amountCents = claim.allocation.amountMinor;
  await appendOrderEvent(orderId, {
    type: "excess_refunded",
    messageKey: "order.event.excess_refunded",
    metadata: { amountMinor: amountCents, adminUserId: actor.adminUserId },
  });
  const after = await findOrderInOrganization(orderId, reach);
  if (!after) throw new NotFoundError({ messageKey: "order.not_found" });
  return { amountCents, status: after.paymentStatus, settlement: await settlementOfOrder(after) };
}
