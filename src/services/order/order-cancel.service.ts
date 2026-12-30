import { findOrderById } from "../../repositories/order/order.repository.js";
import type { CustomerOrderView } from "../../models/order/order.types.js";
import { presentCustomerOrder, type CustomerOrderReader } from "./customer-order-view.js";
import { transitionOrder, availableTransitions } from "./workflow/transition.service.js";
import { resolveOrderState } from "./workflow/workflow.service.js";
import { BadGatewayError, ConflictError } from "../../utils/app-error.js";
import { loadMyOrder } from "./order-read.service.js";
import { raiseClaim } from "./claim/claim.service.js";
import { resolveMessage } from "../../i18n/message-catalog.js";
import { localeOrDefault } from "../i18n/locale-settings.js";

/**
 * What a customer may do to their own order.
 *
 * Since M29 T29.13 the `CANCELLABLE` set is gone: whether an order can still be
 * cancelled is the workflow's answer — a transition marked `allowCustomer` out
 * of the state the order is in. That is also what makes it correct when a shop
 * adds a state: `awaiting_pickup` is cancellable exactly if its owner said so.
 */

/**
 * The withdrawal reason a legacy `/withdraw` request is raised under (T40.1f).
 *
 * The 14-day constant that used to live here is gone: the window is now the
 * `withdrawal` reason's own `deadlineDays`, so a shop changes it without a
 * deploy. What is kept is the reason KEY, because this endpoint's contract says
 * "a withdrawal" and not "whichever reason happens to be first".
 */
const WITHDRAWAL_REASON_KEY = "withdrawal";

/**
 * The notes surfaced with a withdrawal request, from the message catalogue in the order's language
 * (F-642). They were three English sentences about a provenance seal and an authenticity guarantee:
 * one shop's trade, written into every shop's response and its email. What is kept is the keys, so
 * the response and the email stay in lockstep.
 */
const WITHDRAWAL_NOTE_KEYS = [
  "withdrawal.note_condition",
  "withdrawal.note_packaging",
  "withdrawal.note_rights",
];

/** The withdrawal notes, resolved in `locale` (the shop's default where the order has none). */
export async function withdrawalNotes(locale?: string | null): Promise<string[]> {
  const language = await localeOrDefault(locale);
  return WITHDRAWAL_NOTE_KEYS.map((key) => resolveMessage(key, language));
}

export interface CancelOrderInput {
  confirm: boolean;
  reason?: string | null;
}

/**
 * Why this order cannot be cancelled, in a sentence that is true of it (#873).
 *
 * 🔴 Every state with no customer route to CANCELLED answered _"this order has
 * already been dispatched"_. A customer who had **already cancelled** was told
 * their order had shipped; so was one whose order was refunded, and one whose
 * order never left PENDING because a shop's workflow simply has no customer
 * cancellation at all. A refusal that is false about the request is worse than a
 * vague one: it sends the reader to the returns flow for a parcel that does not
 * exist.
 *
 * ## Derived from the state's own flags, not from a list of state keys
 *
 * A shop invents states — `awaiting_pickup`, `in_atelier` — so a hand-written
 * map of keys would be right for the seed and silent for every instance that
 * used the feature. `category` and `fulfilled` are declared on every state,
 * including invented ones, and they are what the rest of this module already
 * reads. The order below is the order the reasons are worth reporting in: what
 * the order IS beats what was done to it, and "already cancelled" beats both.
 */
function cancelRefusal(state: { category: string; fulfilled: boolean } | null): {
  messageKey: string;
} {
  if (state?.category === "CANCELLED") return { messageKey: "order.already_cancelled" };
  if (state?.category === "REFUNDED") return { messageKey: "order.already_refunded" };
  if (state?.fulfilled) return { messageKey: "order.already_dispatched" };
  if (state?.category === "COMPLETED") return { messageKey: "order.already_completed" };
  // Everything else: the workflow offers this customer no way out of this state.
  // Deliberately says nothing about WHY — a shop's own state may refuse for a
  // reason this service has no vocabulary for, and inventing one would be the
  // defect again with a different sentence.
  return { messageKey: "order.cancel_not_available" };
}

/**
 * Guarded customer cancellation (the client's "depth line"). The explicit
 * `confirm:true` is enforced by the transition's own `guard.customer_confirmed`,
 * as is the refund, the restock and the email — all of which the workflow now
 * owns. This function's remaining job is to find the customer's route OUT of
 * their order's state, and to refuse politely when there isn't one.
 */
export async function cancelMyOrder(
  userId: string,
  orderId: string,
  input: CancelOrderInput,
  reader: CustomerOrderReader = { locale: "en" },
): Promise<CustomerOrderView> {
  const order = await loadMyOrder(userId, orderId);

  const options = await availableTransitions(order.stateKey, { kind: "customer", userId });
  // "Cancellable" is whatever the workflow says leads to a CANCELLED state.
  const cancellations = await Promise.all(
    options.map(async (transition) => ({
      transition,
      to: await resolveOrderState(transition.toKey),
    })),
  );
  const cancellation = cancellations.find((option) => option.to?.category === "CANCELLED");
  if (!cancellation) {
    throw new ConflictError(cancelRefusal(await resolveOrderState(order.stateKey)));
  }

  const { order: updated } = await transitionOrder(
    orderId,
    cancellation.transition.toKey,
    { kind: "customer", userId },
    { confirm: input.confirm, reason: input.reason ?? null },
  ).catch((error: unknown) => {
    // The gateway did not give the money back. What an operator is told to do
    // about it is not the customer's to do.
    if (error instanceof BadGatewayError && error.messageKey?.startsWith("order_payment.refund_")) {
      throw new BadGatewayError(undefined, {
        message: error.message,
        messageKey: "order.cancel_refund_failed",
      });
    }
    throw error;
  });
  // Read back, so its timeline holds the move just written: who cancelled is
  // read from that entry.
  return presentCustomerOrder((await findOrderById(orderId)) ?? updated, reader);
}

export interface WithdrawalResult {
  order: CustomerOrderView;
  withdrawal: { deadline: string; notes: string[] };
}

/**
 * The legacy withdrawal endpoint, now raising a CLAIM (M40 T40.1f).
 *
 * ## What changed, and what deliberately did not
 *
 * This used to write an `OrderEvent`, send an email and return a deadline it
 * computed from a constant. No record, no process, no queue — so "where has my
 * return got to" had no answer anywhere in the system.
 *
 * It now raises a real claim, for every line of the order, under the
 * `withdrawal` reason. **The response shape is unchanged**, because the
 * storefront reads `withdrawal.deadline` and `withdrawal.notes`.
 *
 * The refusals did NOT keep their keys, whatever this comment used to say
 * (#1100). A withdrawal refused for the window now answers `claim.window_closed`
 * and one refused before delivery answers `claim.not_delivered` — the `days`
 * parameter survived the move and the key did not, and
 * `order.withdrawal_window_closed` / `order.only_delivered_withdrawable` sat in
 * both catalogues for a milestone afterwards with nothing able to produce them.
 *
 * ## Cancellation is deliberately NOT folded in
 *
 * The tempting move is to make `cancelMyOrder` a claim too. It should not be:
 * cancelling an undelivered order has no goods coming back, no inspection and
 * nothing to restock, and forcing it through a return workflow would make the
 * common case worse for the sake of one abstraction. A withdrawal is a
 * post-delivery RETURN; a cancellation is a pre-dispatch STOP. They look alike
 * and are not, and this comment is here so the next reader does not merge them.
 */
export async function requestWithdrawal(
  userId: string,
  orderId: string,
  reason?: string | null,
  reader: CustomerOrderReader = { locale: "en" },
): Promise<WithdrawalResult> {
  const order = await loadMyOrder(userId, orderId);

  // Exactly one claim, never a claim plus a legacy event that later diverge
  // (AC5). The event this used to write is gone with it: two records of the
  // same intent is how a support team learns to distrust the system.
  const claim = await raiseClaim(userId, {
    orderId,
    reasonKey: WITHDRAWAL_REASON_KEY,
    // Every line, because that is what the old endpoint meant: it had no line
    // selection at all. A customer who wants to return part of an order uses
    // the claim endpoint, which does.
    items: order.lines.map((line) => ({ orderLineId: line.id, quantity: line.quantity })),
    note: reason?.trim() || null,
    locale: order.locale,
  });

  const refreshed = await findOrderById(orderId);
  return {
    order: await presentCustomerOrder(refreshed ?? order, reader),
    withdrawal: {
      // From the CLAIM's own frozen deadline rather than recomputed, so the
      // figure the customer is shown is the one the claim was accepted under.
      deadline: (claim.deadlineAt ?? new Date()).toISOString(),
      notes: await withdrawalNotes(order.locale),
    },
  };
}
