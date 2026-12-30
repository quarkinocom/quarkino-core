import {
  appendOrderEvent,
  findOrderById,
  updateOrder,
} from "../../repositories/order/order.repository.js";
import {
  assertTransitionPermitted,
  resolvePaidTargetState,
  transitionOrder,
} from "./workflow/transition.service.js";
import { actorAdminId } from "./workflow/types.js";
import type { TransitionActor } from "./workflow/types.js";
import { prisma } from "../../database/prisma.js";
import { ConflictError } from "../../utils/app-error.js";
import { receivedMinorOf, wasSettled } from "./money-by-hand.js";
import { logger } from "../../lib/logger.js";
import { captureChange } from "../history/capture.js";
import { reportsChanged } from "../reports/invalidation.js";
import { isPastItsBalance } from "./order-balance.js";
import { cancelRemindersFor } from "../notifications/reminders/scheduler.js";

/**
 * Settling a payment onto its order (M29 T29.25) — the shared follow-on that
 * both the offline admin-confirm and the generic payment webhook use, so a
 * gateway callback and an operator's click drive an order to paid (or fail it)
 * the exact same way, through the workflow, once.
 *
 * The order's half of `payment-settlement.service.ts`, which is the payments
 * module's since M81 T81.7 and imports no order: it reaches these three through
 * the shop's `order` payable kind (`order-payable-kind.ts`, M81 T81.8), which
 * calls them once the settlement's transaction has committed. The shop's own
 * callers (a gateway event with no attempt in the ledger, a payment an operator
 * records) call them here.
 */

/**
 * The 403 `driveOrderToPaid` would throw, asked BEFORE any money is written
 * (#987).
 *
 * Both operator-driven callers record the payment first and drive the order
 * second, which is the right order for everything except a refusal: a 403
 * raised after the ledger row exists leaves an attempt marked settled against
 * an order that never moved, and both callers are idempotent on that row, so
 * the retry returns early and the order stays stranded. Called at the top of
 * the two paths a person drives; the webhook has nothing to ask.
 *
 * Silent where the drive itself would be a no-op — an unknown or already-paid
 * order, or a state the workflow offers no paid move from — so it can never
 * refuse something that was not going to happen.
 */
export async function assertMayDriveOrderToPaid(
  relatedId: string | null,
  actor: TransitionActor,
): Promise<void> {
  if (!relatedId) return;
  const order = await findOrderById(relatedId);
  // One settled before makes no move, so there is none to ask about (#79).
  if (!order || wasSettled(order)) return;
  const toStateKey = await resolvePaidTargetState(order.stateKey);
  if (!toStateKey) return;
  await assertTransitionPermitted(order.stateKey, toStateKey, actor);
}

/**
 * What became of a drive to paid (review P2). The three that move nothing
 * used to be one silent `return`, which is right for a caller repeating
 * itself and wrong for one holding money: a payment confirmed for an order
 * that is paid already, or that the workflow can no longer take to paid, is
 * money with nowhere to go, and its caller has to be able to say so.
 */
export type DriveToPaid =
  | "paid"
  /** Settled before: what has arrived is counted, whether it now covers the order or not (#79). */
  | "balance"
  | "already_paid"
  | "no_order"
  | "no_paid_state";

/**
 * Drive a related order to its paid state, once — idempotent on `paymentStatus`.
 *
 * 🔒 The ACTOR is a parameter and has no default (#987). It used to be
 * `{ kind: "system", reason }` written here, which was truthful for the one
 * caller that is a gateway callback and a lie for the two that are a person at
 * a desk — and a lie with teeth, because `permitted()` grants the system every
 * transition. A default would have kept both properties: the webhook's actor is
 * one line at its own call site, and the next caller has to say who it is.
 */
export async function driveOrderToPaid(
  relatedId: string | null,
  actor: TransitionActor,
  /** What the order's history says about it: a catalogue key (#312). */
  messageKey = "order.event.payment_confirmed",
): Promise<DriveToPaid> {
  if (!relatedId) return "no_order";
  const order = await findOrderById(relatedId);
  if (!order) return "no_order";
  if (order.paymentStatus === "PAID") return "already_paid"; // settled before
  if (wasSettled(order)) {
    // Paid, then edited until it owed (#79). Its goods are sold, its codes spent
    // and its state its own: only the money is said again.
    if (await isPastItsBalance(order)) return "no_paid_state";
    return squareUp(order.id, messageKey);
  }

  const toStateKey = await resolvePaidTargetState(order.stateKey);
  if (!toStateKey) {
    logger.error(
      { orderId: order.id, stateKey: order.stateKey },
      "payment confirmed but the workflow offers no paid state from here",
    );
    return "no_paid_state";
  }
  // `settle_payment`'s effects (stock commit, coupon count, both emails) run here
  // just as they do for a Stripe webhook — the money's provenance differs, the
  // fulfilment does not.
  try {
    await transitionOrder(order.id, toStateKey, actor, { messageKey });
  } catch (error) {
    // An edit and a payment that each cover the order may drive it together: the
    // one that comes second finds it done.
    const now = error instanceof ConflictError ? await findOrderById(order.id) : null;
    if (now?.paymentStatus === "PAID") return "already_paid";
    throw error;
  }
  await stateWhatWasReceived(order.id);

  // The reason for an unpaid-order reminder has just disappeared (M41 T41.5b).
  // Cancelling is an OPTIMISATION — the send re-checks the payment status
  // anyway, which is what makes a forgotten path cost a queue entry rather than
  // a wrong message — but a customer who paid should not have a job sitting
  // there with their name on it either.
  await cancelRemindersFor("order", order.id, "the order was paid");
  return "paid";
}

/**
 * Says a settled order is paid again where what was received covers what it costs
 * now, asked under its lock: an edit may have raised it since the caller looked.
 */
async function squareUp(orderId: string, eventKey: string): Promise<DriveToPaid> {
  const result = await prisma.$transaction(async (tx): Promise<DriveToPaid> => {
    await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${orderId} FOR UPDATE`;
    const order = await tx.order.findUnique({ where: { id: orderId } });
    if (!order) return "no_order";
    if (order.paymentStatus !== "PARTIALLY_PAID") return "already_paid";
    const received = await receivedMinorOf(order, tx);
    if (received < order.totalCents - order.walletAppliedCents) return "balance";
    const after = await tx.order.update({
      where: { id: orderId },
      data: { paymentStatus: "PAID", paidCents: received },
    });
    await captureChange(tx, "order", { before: order, after });
    await appendOrderEvent(orderId, { type: "payment_balance_settled", messageKey: eventKey }, tx);
    return "balance";
  });
  const order = await findOrderById(orderId);
  if (order) await reportsChanged(order.organizationId, "orders");
  return result;
}

/**
 * The settling move says "paid" whatever arrived, and the order says what did
 * where that is another amount than it costs (#79). An edit after the payment
 * was started, or while it was being settled, may have raised the total: the
 * order owes the rest. Or brought it down: the shop holds what is above, which
 * its history says and `settlement` counts, to be given back. Asked under the
 * order's lock, after the move: an edit that comes later finds the order settled
 * and decides itself. One with no money on the ledger has nothing to be compared
 * with.
 */
async function stateWhatWasReceived(orderId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${orderId} FOR UPDATE`;
    const order = await tx.order.findUnique({ where: { id: orderId } });
    if (order?.paymentStatus !== "PAID") return;
    const held = await receivedMinorOf(order, tx);
    const above = held - (order.totalCents - order.walletAppliedCents);
    if (held === 0 || above === 0) return;
    const after = await tx.order.update({
      where: { id: orderId },
      data: { paidCents: held, ...(above < 0 ? { paymentStatus: "PARTIALLY_PAID" } : {}) },
    });
    await captureChange(tx, "order", { before: order, after });
    if (above > 0) {
      await appendOrderEvent(
        orderId,
        {
          type: "paid_above_total",
          messageKey: "order.event.paid_above_total",
          metadata: { receivedMinor: held, aboveMinor: above },
        },
        tx,
      );
    }
  });
}

/**
 * An attempt ended without money, so the ORDER goes back to payable (#734).
 *
 * ## What this used to do, and the road it closed
 *
 * It set `Order.paymentStatus = "FAILED"`, and `startPaymentForOrder` refuses an
 * order that is not `PENDING` or `PARTIALLY_PAID`. While Stripe and offline were
 * the only providers nobody could reach that state by choice. A redirect gateway
 * makes it one click: the customer lands on the bank page, thinks better of it,
 * presses cancel — and the order they merely abandoned is now unpayable, by
 * them or by anybody.
 *
 * ## Why the order is released rather than failed, for a decline too
 *
 * The argument for failing it was visibility: an attempt left `PENDING` for ever
 * is a dead end nobody can see. That argument is answered somewhere better now.
 * Every attempt is a `PaymentTransaction` row with its own terminal status, and
 * the ledger is a record of its own rather than a thing hanging off one order — so "how many times did this customer go to a gateway, and what
 * did each one say" is a query, not an inference from a single column on the
 * order.
 *
 * A decline is released for the same reason an abandonment is, and the reason is
 * a real customer's: a card that was refused is a reason to try another card, or
 * another gateway. Leaving the order `FAILED` after a decline means the customer
 * whose bank glitched has to ring somebody. The ORDER's status answers "has this
 * been paid for"; it was never meant to answer "did the last attempt work".
 *
 * ## The event says WHICH, because the ledger cannot say it twice
 *
 * `payment_abandoned` and `payment_failed` are separate event types (AC 3). An
 * operator reading an order's history can tell "they changed their mind" from
 * "the bank said no" without opening the transaction ledger, and the two are
 * genuinely different: one is a lost sale to follow up, the other may be a
 * broken payment method.
 *
 * Clearing `paymentIntentId` is what makes the next attempt a NEW one rather
 * than a resume of the dead one — see `startPaymentForOrder`, which would
 * otherwise take the resume branch into a gateway authority that has expired.
 */
export async function releaseRelatedOrder(
  relatedId: string | null,
  outcome: "FAILED" | "CANCELLED",
  /**
   * What the history says (#312): a catalogue key, else the outcome's own; and
   * the reason a person or a gateway gave, which goes in the note operators
   * read and is never made the event's text.
   */
  text: { messageKey?: string; note?: string | null; keepAttempt?: boolean } = {},
  /**
   * The operator who decided it, when one did (#987). A gateway decline has
   * none and passes nothing; an offline receipt an operator refused has a name,
   * and the event is the only place the order itself records it — this path
   * writes an event rather than driving a transition, so there is no
   * `OrderEvent.metadata.adminUserId` coming from `transitionOrder`.
   */
  actor?: TransitionActor,
): Promise<void> {
  if (!relatedId) return;
  const order = await findOrderById(relatedId);
  // Never touch an order that has money against it. `PARTIALLY_PAID` is
  // deliberately not released either: a deposit has arrived, and the balance is
  // owed on an order that is already payable — there is nothing to release.
  if (!order || order.paymentStatus !== "PENDING") return;
  // Unless what ended was refused before it began: what the order names is then
  // another attempt, which may be open at its gateway.
  if (!text.keepAttempt) {
    await updateOrder(order.id, { paymentIntentId: null, paymentProviderKey: null });
  }
  const adminId = actor ? actorAdminId(actor) : null;
  await appendOrderEvent(order.id, {
    type: outcome === "CANCELLED" ? "payment_abandoned" : "payment_failed",
    messageKey:
      text.messageKey ??
      (outcome === "CANCELLED" ? "order.event.payment_abandoned" : "order.event.payment_failed"),
    note: text.note ?? null,
    ...(actor
      ? {
          metadata: {
            actor: actor.kind,
            ...(adminId ? { adminUserId: adminId } : {}),
          },
        }
      : {}),
  });
}

/**
 * An order with nothing to pay is paid the moment it is placed: a code or a
 * price took it to zero, or store credit covers it all. There is no payment to
 * wait for, and none can be recorded or taken (a payment is more than zero), so
 * left alone it sat unpaid until the sweep cancelled it. True when it moved.
 */
export async function settleOrderWithNothingToPay(
  order: {
    id: string;
    totalCents: number;
    walletAppliedCents: number;
    paidCents: number;
  },
  /** Said in its history instead: an edit brought it here, not its placing (#79). */
  messageKey?: string,
): Promise<boolean> {
  if (order.totalCents - order.walletAppliedCents - order.paidCents > 0) return false;
  const byStoreCredit = order.walletAppliedCents > 0;
  const reached = await driveOrderToPaid(
    order.id,
    { kind: "system", reason: byStoreCredit ? "wallet-full-coverage" : "nothing-to-pay" },
    messageKey ??
      (byStoreCredit ? "order.event.paid_from_store_credit" : "order.event.nothing_to_pay"),
  );
  return reached === "paid" || reached === "balance";
}
