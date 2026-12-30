import {
  appendOrderEvent,
  findOrderById,
  findOrderByPaymentIntentId,
  updateOrder,
  type OrderWithDetail,
} from "../../repositories/order/order.repository.js";
import {
  availableTransitions,
  resolvePaidTargetState,
  transitionOrder,
} from "../order/workflow/transition.service.js";
import { resolveOrderState } from "../order/workflow/workflow.service.js";
import {
  NOT_APPLIED_FLAG,
  PAYMENTS_UNRECORDED_GATEWAY_EVENT,
  findPaymentTransactionByProviderRef,
  refuseUnrecordedConfirmation,
  type UnrecordedGatewayEvent,
} from "../../modules/payments/public/index.js";
import { orderAmountDue } from "../order/order-payable-kind.js";
import { recordGatewayRefundNotice } from "../order/refund-claim.js";
import { wasSettled } from "../order/money-by-hand.js";
import { defineDecorator } from "../decoration/define.js";
import { logger } from "../../lib/logger.js";

/**
 * What a gateway says about an ORDER that the payment ledger has no attempt
 * for (M81 T81.8): the shop's answer to `payments.gateway.unrecorded`.
 *
 * The Stripe webhook is the payments module's now. An event that names a
 * recorded attempt is settled there, and the order is told as a payable kind
 * (`services/order/order-payable-kind.ts`). What is left here is what a kind
 * cannot be asked: an order that carries the gateway's reference and has no
 * `PaymentTransaction` (one paid for before the ledger existed), and a refund
 * made at the gateway. Both find the order by the reference it keeps.
 *
 * 🔒 A confirmation is compared here too (D81.6). There is no attempt to
 * compare with, so what the gateway received is compared with what the ORDER
 * still owes, in the order's currency. Another amount, another currency or no
 * amount at all moves no order: an attempt is recorded for what the order owes
 * and the confirmation is put to the payments module's settlement, which
 * refuses it, marks it `payments.amount_mismatch` and tells ops once, as for
 * any other. A refund made at the gateway is not a confirmation and is
 * recorded as it always was.
 */

/** Finds the order an intent/charge belongs to (metadata.orderId, else the intent id). */
async function orderForIntent(event: UnrecordedGatewayEvent): Promise<OrderWithDetail | null> {
  const orderId = event.metadata.orderId;
  if (orderId) {
    const byMeta = await findOrderById(orderId);
    if (byMeta) return byMeta;
  }
  return event.providerRef ? findOrderByPaymentIntentId(event.providerRef) : null;
}

/**
 * The order a refunded charge was taken for: the one that names it, else the one
 * the ledger says it paid (#79: an order paid again after an edit names its first
 * charge only). A payment that was not applied to its order is not the order's.
 */
async function orderOfCharge(providerRef: string): Promise<OrderWithDetail | null> {
  const named = await findOrderByPaymentIntentId(providerRef);
  if (named) return named;
  const paid = await findPaymentTransactionByProviderRef(providerRef);
  if (paid?.relatedType !== "order" || !paid.relatedId || paid.status !== "CONFIRMED") return null;
  return paid.opsFlag === NOT_APPLIED_FLAG ? null : findOrderById(paid.relatedId);
}

async function onPaymentSucceeded(event: UnrecordedGatewayEvent): Promise<boolean> {
  const order = await orderForIntent(event);
  if (!order) return false;
  if (order.paymentStatus === "PAID") return true; // already settled (idempotent)

  const owed = await orderAmountDue(order);
  // The charge that settled it, told again after an edit left it owing (#79).
  const settled = wasSettled(order);
  if (settled && event.providerRef === order.paymentIntentId) return true;
  if (
    // Every payment of a balance is on the ledger before its gateway is asked, so
    // one that is not is put to an operator, and never to the settling move.
    settled ||
    event.amountMinor !== owed.amountMinor ||
    event.currencyCode?.trim().toUpperCase() !== owed.currencyCode.trim().toUpperCase()
  ) {
    // Taken, and nothing settled: the order stays as it was. An event with no
    // reference cannot be kept under one, and is left to the log.
    if (event.providerRef) {
      await refuseUnrecordedConfirmation({
        providerKey: event.providerKey,
        providerRef: event.providerRef,
        payable: { kind: "order", id: order.id },
        owed: { ...owed, userId: order.userId },
        reported: { amountMinor: event.amountMinor, currencyCode: event.currencyCode },
        source: "stripe-webhook",
      });
    } else {
      logger.error(
        { orderId: order.id, owed, reported: event.amountMinor },
        "a gateway confirmed an order for another amount, and named no payment to keep it under",
      );
    }
    return true;
  }

  const toStateKey = await resolvePaidTargetState(order.stateKey);
  if (!toStateKey) {
    logger.error(
      { orderId: order.id, stateKey: order.stateKey },
      "payment settled but the workflow offers no paid state from here",
    );
    return true;
  }

  // The settlement, the stock commit, the coupon count and both emails are the
  // `settle_payment` transition's own effects now (M29 T29.13).
  await transitionOrder(
    order.id,
    toStateKey,
    { kind: "system", reason: "stripe-webhook" },
    {
      messageKey: "order.event.payment_received",
    },
  );
  return true;
}

async function onPaymentFailed(event: UnrecordedGatewayEvent): Promise<boolean> {
  const order = await orderForIntent(event);
  if (!order) return false;
  if (order.paymentStatus !== "PENDING") return true;
  // The order stays PENDING — a declined card is a reason to try another card,
  // not a reason to make the order unpayable (#734). The event below puts the
  // decline in the order's history where an operator reads it.
  //
  // Unlike a redirect gateway, the intent id is KEPT. A Stripe PaymentIntent
  // survives a failed charge (it returns to `requires_payment_method`) and is
  // the thing the customer retries against, so `startPaymentForOrder` SHOULD
  // take its resume branch here — Stripe is the one provider that implements
  // `resume`. Clearing it would strand a live intent and open a second one.
  await appendOrderEvent(order.id, {
    type: "payment_failed",
    messageKey: "order.event.payment_failed",
  });
  return true;
}

/**
 * A refund that happened AT STRIPE (from their dashboard, or a dispute). The
 * money is already back, so this records the fact rather than re-issuing it:
 * the order is moved with the refund pre-effect skipped, because a second
 * refund call would fail — or worse, succeed.
 */
async function onChargeRefunded(event: UnrecordedGatewayEvent): Promise<boolean> {
  const order = event.providerRef ? await orderOfCharge(event.providerRef) : null;
  if (!order) return false;
  // An order already refunded is not looked at again. That also leaves alone
  // a row refunded before the notice wrote its whole figure, which a redelivered
  // notice would otherwise rewrite; the upgrade note says how to find those.
  if (order.paymentStatus === "REFUNDED") return true;

  // 🔴 A PART refunded is not the order refunded (#9: F-103). The notice moved
  // the whole order to its refunded state, with that state's effects (a
  // membership ended, downloads revoked), for any amount, because nothing read
  // the amount. `amount_refunded` is the charge's refunded total so far, and
  // the charge is the card's part of the order: until that part is back in
  // full the order stays where it is and the part is recorded. A notice that
  // names no amount is taken as the whole, as before.
  // Money taken by hand is not on the charge (F-101): what is still held keeps
  // the order from being refunded, and what went back already counts.
  // A part and the whole are recorded by the same locked writer, as an attempt
  // for what the notice adds; the whole then moves the order. The verdict is
  // the locked one: a refund we started was counted when it was claimed, so its
  // notice adds nothing and still moves the order once the card's part is back.
  const verdict = await recordGatewayRefundNotice(
    order.id,
    event.amountMinor ?? null,
    event.providerRef ?? undefined,
  );
  if (!verdict?.whole) return true;

  const options = await availableTransitions(order.stateKey, {
    kind: "system",
    reason: "stripe-webhook",
  });
  let target: string | null = null;
  for (const transition of options) {
    const to = await resolveOrderState(transition.toKey);
    if (to?.category === "REFUNDED") target = to.key;
  }
  if (!target) {
    // No refunded state reachable from here — record it and let ops decide.
    await updateOrder(order.id, { paymentStatus: "REFUNDED" });
    await appendOrderEvent(order.id, { type: "refunded", messageKey: "order.event.refunded" });
    return true;
  }
  await transitionOrder(
    order.id,
    target,
    { kind: "system", reason: "stripe-refund" },
    {
      messageKey: "order.event.refunded",
      // Stripe already moved the money; asking it again would refund twice.
      skipEffectKeys: ["pre.refund_payment"],
    },
  );
  return true;
}

/** The order this event is about, moved; false where it is about no order. */
export function takeForAnOrder(event: UnrecordedGatewayEvent): Promise<boolean> {
  switch (event.kind) {
    case "paid":
      return onPaymentSucceeded(event);
    case "failed":
      return onPaymentFailed(event);
    case "refunded":
      return onChargeRefunded(event);
  }
}

/**
 * An event about one of the shop's orders is taken here; any other is left to
 * whoever was asked before, down to the payments module's own answer.
 */
export const ordersTakeUnrecordedGatewayEvents = defineDecorator(
  PAYMENTS_UNRECORDED_GATEWAY_EVENT,
  {
    key: "commerce.order-takes-unrecorded-gateway-event",
    order: 100,
    decorate: (inner) => async (event) => (await takeForAnOrder(event)) || inner(event),
  },
);
