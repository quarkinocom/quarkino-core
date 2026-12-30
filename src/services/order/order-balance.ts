import type { Prisma } from "../../generated/prisma/client.js";
import type { ConfirmedPayment } from "../../modules/payments/public/index.js";
import { prisma } from "../../database/prisma.js";
import { appendOrderEvent } from "../../repositories/order/order.repository.js";
import { captureChange } from "../history/capture.js";
import { DRAFT_STATE_KEY } from "./draft-state.js";
import { isGatewayPayment, receivedMinorOf, wasSettled } from "./money-by-hand.js";
import { resolveOrderState } from "./workflow/workflow.service.js";

/**
 * The balance of an order that was paid and then edited until it owed (#79):
 * whether it may be paid now, and what a payment of it does.
 *
 * Shopify leaves an edited order in its state and sends the customer an invoice
 * for the difference
 * (https://help.shopify.com/en/manual/fulfillment/managing-orders/editing-orders).
 * The same here: the order keeps its state, its stock and its date of payment,
 * and only the money moves.
 */

/** What the two questions here read of an order. */
interface PayableOrder {
  stateKey: string;
  paymentStatus: string;
  paidAt: Date | null;
  closedAt: Date | null;
}

/**
 * Whether the customer may pay the order now, by any way of paying: the one rule
 * the checkout, a payment link, a receipt and the payable kind ask.
 *
 * One never settled is payable while it waits for its payment, a deposit
 * included (M39 T39.5d): a question for the workflow, never a comparison with a
 * literal key. One settled before is payable while it owes, in every state that
 * has not ended, unless it is a draft again or closed: the desk's own rule for
 * recording a payment (F-108, F-112).
 */
export async function takesPayment(order: PayableOrder): Promise<boolean> {
  if (order.paymentStatus !== "PENDING" && order.paymentStatus !== "PARTIALLY_PAID") return false;
  const state = await resolveOrderState(order.stateKey);
  if (!state) return false;
  if (!wasSettled(order)) return state.category === "PENDING";
  return !state.isTerminal && order.stateKey !== DRAFT_STATE_KEY && order.closedAt === null;
}

/**
 * Whether money on its way can no longer be the order's: it was cancelled or
 * refunded, or closed, which nothing moves until it is reopened (F-112). One
 * that was delivered meanwhile still takes it.
 */
export async function isPastItsBalance(
  order: Pick<PayableOrder, "stateKey" | "closedAt">,
): Promise<boolean> {
  if (order.closedAt !== null) return true;
  const category = (await resolveOrderState(order.stateKey))?.category;
  return category === "CANCELLED" || category === "REFUNDED";
}

/**
 * Counts a confirmed payment towards the balance of a settled order, in the
 * transaction that confirms it. False where the order is not one: never settled
 * (the settling move takes the payment), square already, called off or closed.
 *
 * What was received is raised by the payment itself, under the order's lock, and
 * the order is paid only if that covers what it costs NOW: an edit made while
 * the payer was at the gateway leaves it owing the rest. The order goes on
 * naming the charge that first paid it. One that names none a gateway took (it
 * was paid in cash) names this one.
 */
export async function applyToBalance(
  tx: Prisma.TransactionClient,
  orderId: string,
  payment: ConfirmedPayment,
  messageKey: string,
): Promise<boolean> {
  await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${orderId} FOR UPDATE`;
  const order = await tx.order.findUnique({ where: { id: orderId } });
  if (order?.paymentStatus !== "PARTIALLY_PAID" || !wasSettled(order)) return false;
  if (await isPastItsBalance(order)) return false;

  // The payment is on the ledger already, in this transaction.
  const paidCents = Math.max(
    order.paidCents + payment.amountMinor,
    await receivedMinorOf(order, tx),
  );
  const square = paidCents >= order.totalCents - order.walletAppliedCents;
  const names =
    payment.providerRef !== null &&
    isGatewayPayment(payment) &&
    !(await namesACharge(order.paymentIntentId, tx));
  const after = await tx.order.update({
    where: { id: orderId },
    data: {
      paidCents,
      ...(square ? { paymentStatus: "PAID" } : {}),
      ...(names
        ? { paymentIntentId: payment.providerRef, paymentProviderKey: payment.providerKey }
        : {}),
    },
  });
  await captureChange(tx, "order", { before: order, after });
  await appendOrderEvent(
    orderId,
    {
      type: square ? "payment_balance_settled" : "payment_balance_received",
      messageKey,
      metadata: { transactionId: payment.transactionId, amountMinor: payment.amountMinor },
    },
    tx,
  );
  return true;
}

/** Whether the reference an order holds is of money a gateway took. */
async function namesACharge(
  reference: string | null,
  tx: Prisma.TransactionClient,
): Promise<boolean> {
  if (!reference) return false;
  const row = await tx.paymentTransaction.findUnique({
    where: { providerRef: reference },
    select: { status: true, providerKey: true },
  });
  // None on the ledger is a charge older than it.
  return !row || (row.status === "CONFIRMED" && isGatewayPayment(row));
}

/** Whether {@link applyToBalance} counted this payment. */
export async function wasAppliedToBalance(
  orderId: string,
  transactionId: string,
): Promise<boolean> {
  const count = await prisma.orderEvent.count({
    where: {
      orderId,
      type: { in: ["payment_balance_settled", "payment_balance_received"] },
      metadata: { path: ["transactionId"], equals: transactionId },
    },
  });
  return count > 0;
}
