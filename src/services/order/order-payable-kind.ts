import {
  STRIPE_WEBHOOK_SOURCE,
  definePayableKind,
  type PaymentActor,
} from "../../modules/payments/public/index.js";
import {
  appendOrderEvent,
  findOrderById,
  findOrderInOrganization,
  markActedOnByOwner,
  updateOrder,
  type OrderWithDetail,
} from "../../repositories/order/order.repository.js";
import { mayActOnOrder } from "../checkout/order-access.js";
import { reportsChanged } from "../reports/invalidation.js";
import { owedMinorOf, wasSettled, type HeldFigures } from "./money-by-hand.js";
import { applyToBalance, takesPayment, wasAppliedToBalance } from "./order-balance.js";
import { readOrderRulesSnapshot, readTaxBreakdown } from "./order-rules-snapshot.js";
import {
  assertMayDriveOrderToPaid,
  driveOrderToPaid,
  releaseRelatedOrder,
  type DriveToPaid,
} from "./order-payment-settlement.service.js";

/**
 * An order as something that can be paid for (M81 T81.8, D81.5): the shop's
 * payable kind.
 *
 * Payments record and settle an attempt and import no order. This is what
 * they are told of one: what it still owes, who may pay it, and what a
 * settled attempt does to it. The parts are the ones the settlement called
 * directly while payments were a part of the shop: the order found within the
 * operator's organisation (#1110), the refusal asked before any money is
 * written (#987), the workflow's paid move, and the release back to payable
 * (#734). A payments actor is a `TransitionActor`, member for member.
 *
 * ## Why the order moves AFTER the settle's transaction, not inside it
 *
 * `onConfirmed` runs in the transaction that writes the payment's status, and
 * the order workflow cannot: `transitionOrder` opens transactions of its own,
 * runs guards and effects that reach a gateway, a queue and the stock, and
 * writes through the shared client. So this kind writes nothing in the
 * transaction and drives the workflow in `afterConfirmed`, once, by the caller
 * that moved the status, which is the order the two were always written in.
 * A drive that throws leaves a confirmed attempt against an unpaid order.
 * The settlement marks the attempt (`payments.follow_up_failed`) and tells
 * the operators, and the same confirmation arriving again, or an operator
 * confirming it again, calls `afterConfirmed` once more with `redelivered`
 * (review P6): `driveOrderToPaid` is idempotent on the order's own payment
 * status, so the order is driven if it is still unpaid and left alone if it
 * is not. Before T81.8 the Stripe handler did that by reading the order's
 * status; in between, a redelivery found the attempt settled and drove
 * nothing. A process that DIES between the two leaves no mark, as it could
 * before: an operator records the payment at the desk.
 *
 * The balance of an order that was settled before is the exception (#79): it
 * makes no move, so `onConfirmed` counts it in that same transaction
 * (`order-balance.ts`) and `afterConfirmed` finds it done.
 *
 * What it cannot do is see two payments of one order confirmed in the same
 * instant: both find it unpaid and both drive, and which of them the
 * workflow lets through is `transitionOrder`'s to decide. One after the other
 * is the case this kind answers (review P2).
 */

/** The order's event when its payment was settled by a person at the desk. */
const CONFIRMED_AT_THE_DESK = "order.event.offline_payment_confirmed";
const REJECTED_AT_THE_DESK = "order.event.offline_payment_rejected";
/** And when the gateway itself cancelled the payment (review P1). */
const CANCELLED_AT_THE_GATEWAY = "order.event.payment_cancelled_at_gateway";

/** Why a payment that arrived did not pay its order, as an operator reads it (review P2). */
const NOT_APPLIED: Record<DriveToPaid, string | null> = {
  paid: null,
  balance: null,
  already_paid: "The order was already paid by another payment.",
  no_order: "The order it was for does not exist.",
  no_paid_state: "The order can no longer be taken to paid from the state it is in.",
};

/** What the workflow is told: the system's word, or the operator's with what they hold. */
const operatorOf = (actor: PaymentActor) => (actor.kind === "operator" ? actor : undefined);

/**
 * What an order still owes a gateway, and in which currency: what store credit
 * did not cover (M29 T29.17c), less what has already ARRIVED (M39 T39.5d: a
 * deposit taken at the desk leaves the balance), in the currency of the
 * order's FROZEN rules. One definition, read by the kind when a payment starts
 * and by the shop when a gateway confirms a payment the ledger never recorded.
 */
export async function orderAmountDue(
  order: HeldFigures & Pick<OrderWithDetail, "rulesSnapshot" | "currency">,
): Promise<{ amountMinor: number; currencyCode: string }> {
  return {
    amountMinor: await owedMinorOf(order),
    currencyCode: readOrderRulesSnapshot(order.rulesSnapshot)?.currency.code ?? order.currency,
  };
}

export const orderPayableKind = definePayableKind({
  key: "order",
  label: "Order",

  async describe(orderId) {
    const order = await findOrderById(orderId);
    if (!order) return null;
    if (!(await takesPayment(order))) return null;
    const { amountMinor, currencyCode } = await orderAmountDue(order);
    if (amountMinor <= 0) return null;

    // Everything the gateway is told comes from the order's FROZEN rules, not
    // the live ones: the customer is charged what they agreed to (M29 T29.14).
    // The tax facts travel as metadata so a gateway-side reconciliation
    // matches our invoice.
    const snapshot = readOrderRulesSnapshot(order.rulesSnapshot);
    const breakdown = readTaxBreakdown(order.taxBreakdown);
    const behavior = snapshot?.money.taxBehavior;
    const metadata: Record<string, string> = { orderId: order.id };
    if (behavior) metadata.taxBehavior = behavior.toLowerCase();
    metadata.taxAmountMinor = String(order.vatCents);
    if (breakdown.length > 0) {
      metadata.taxSummary = breakdown.map((c) => `${c.key} ${c.percent}%`).join(", ");
    }
    return {
      amountMinor,
      currencyCode,
      userId: order.userId,
      organizationId: order.organizationId,
      description: `Order ${order.orderNumber}`,
      metadata,
    };
  },

  // Whose storefront the buyer returns to (#242), paid or not: `describe`
  // answers null once the order owes nothing.
  async organizationOf(orderId) {
    return (await findOrderById(orderId))?.organizationId ?? null;
  },

  // The one rule about who may act on an order (#862), asked as it is asked
  // at the checkout: the buyer, or a guest holding the order's own token.
  async mayPay(orderId, actor) {
    const order = await findOrderById(orderId);
    if (!order) return false;
    return mayActOnOrder(order, {
      requesterUserId: actor.userId,
      guestToken: actor.guestToken ?? null,
    });
  },

  // The order mirrors the provider and its reference, so the webhook and any
  // refund reach the same gateway that was charged. One that was settled names
  // the charge that paid it: an attempt at its balance may come to nothing, and
  // is found on the ledger (#79).
  async onStarted(orderId, attempt) {
    const order = await findOrderById(orderId);
    if (order && !wasSettled(order)) {
      await updateOrder(orderId, {
        paymentProviderKey: attempt.providerKey,
        paymentIntentId: attempt.providerRef,
      });
    }
    if (attempt.payerUserId) await markActedOnByOwner(orderId, attempt.payerUserId);
  },

  // Only a balance in the transaction: see the header.
  async onConfirmed(tx, orderId, payment) {
    await applyToBalance(
      tx,
      orderId,
      payment,
      payment.confirmedBy.kind === "operator"
        ? CONFIRMED_AT_THE_DESK
        : "order.event.payment_received",
    );
  },
  onClosed: () => Promise.resolve(),

  // 🔒 The drive ANSWERS, and an answer that moved nothing is passed on
  // (review P2). The settlement calls this once, for the confirmation that
  // moved the attempt, so an order found paid here was paid by ANOTHER
  // payment and this one is a second: it is not applied, the attempt is
  // marked and the operators are told. The same for an order that has gone,
  // or that its workflow can no longer take to paid (cancelled while the
  // payer was at the gateway).
  async afterConfirmed(orderId, payment, context) {
    if (await wasAppliedToBalance(orderId, payment.transactionId)) {
      const order = await findOrderById(orderId);
      if (order) await reportsChanged(order.organizationId, "orders");
      return;
    }
    const messageKey =
      context.actor.kind === "operator"
        ? CONFIRMED_AT_THE_DESK
        : context.actor.reason === STRIPE_WEBHOOK_SOURCE
          ? "order.event.payment_received"
          : undefined;
    const drove = await driveOrderToPaid(orderId, context.actor, messageKey);
    // The order names the attempt that PAID it (F-102). Each start mirrors its
    // own provider and reference, so an order with a transfer and a card
    // started on it named whichever came last, the other was confirmed, and
    // the refund went to a gateway that was never charged — or to the offline
    // provider, which answers success and moves nothing.
    if (drove === "paid" && payment.providerRef) {
      await updateOrder(orderId, {
        paymentProviderKey: payment.providerKey,
        paymentIntentId: payment.providerRef,
      });
    }
    // Another turn after a drive that threw (review P6): an order found paid
    // now was paid in between (the drive got further than it reported, or the
    // desk recorded it). Not a second payment, and nothing to say.
    if (context.redelivered && drove === "already_paid") return;
    const reason = NOT_APPLIED[drove];
    if (reason) return { applied: false, reason };
  },

  // A declined card is a reason to try another card, not a reason to make the
  // order unpayable (#734), and not the end of the attempt either (review
  // P1): the order stays PENDING and the intent id is KEPT. A Stripe
  // PaymentIntent survives a failed charge (it returns to
  // `requires_payment_method`) and is the thing the customer retries against,
  // so `startPaymentForOrder` SHOULD take its resume branch here. Clearing it
  // would strand a live intent and open a second one. The event puts the
  // decline in the order's history, where an operator reads it.
  async onDeclined(orderId) {
    const order = await findOrderById(orderId);
    if (!order || order.paymentStatus !== "PENDING") return;
    await appendOrderEvent(order.id, {
      type: "payment_failed",
      messageKey: "order.event.payment_failed",
    });
  },

  async afterClosed(orderId, closed, context) {
    // An attempt that ENDED without money releases the order, whoever ended
    // it (#734): an operator rejecting a receipt is a decline, not an
    // abandonment, and the customer whose transfer was rejected should be able
    // to send another one without an operator having to reopen the order for
    // them. A gateway that cancelled the payment itself has a dead reference,
    // and the release is what clears it so the next start opens a new one.
    const operator = operatorOf(context.actor);
    // The reason given, by the operator or the gateway, is the note operators
    // read; the event's own text is the catalogue's (#312).
    await releaseRelatedOrder(
      orderId,
      closed.status,
      {
        ...(operator
          ? { messageKey: REJECTED_AT_THE_DESK }
          : context.actor.reason === STRIPE_WEBHOOK_SOURCE
            ? { messageKey: CANCELLED_AT_THE_GATEWAY }
            : {}),
        note: closed.reason ?? null,
        // An attempt that was never begun is not the one the order names: a
        // card payment still open there stays the one that is resumed.
        keepAttempt: context.begun === false,
      },
      operator,
    );
  },

  // The order's own confirmation is what the buyer reads.
  tellsPayerOfConfirmation: true,

  review: {
    // Settling a payment moves an order, so it is an order operation.
    permission: "orders.create",
    // Reading the queue was `orders.list`, which more roles hold than may settle.
    listPermission: "orders.list",
    inReach: async (orderId, access) =>
      orderId !== null && (await findOrderInOrganization(orderId, access)) !== null,
    assertMayConfirm: assertMayDriveOrderToPaid,
  },
});
