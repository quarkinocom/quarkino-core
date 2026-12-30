/**
 * Money recorded against an order by an operator (#9).
 *
 * Its own domain file rather than more keys in `order-desk.ts`: what may be
 * recorded, and when, is a rule about money rather than about composing an
 * order, and a change that adds a file cannot conflict with one that edits
 * another.
 */
export const enOrderPayment = {
  "order_payment.key_reused":
    "This idempotency key was already used for a payment on another order. Send a new key.",
  "order_payment.refund_refused":
    "The payment gateway refused the refund, and nothing was given back. Try again, or give it back at the gateway's own site.",
  "order_payment.refund_refused_in_part":
    "The payment gateway gave back {amount} and refused the rest. Read the order again before you try the rest.",
  "order_payment.refund_unanswered":
    "The payment gateway did not answer, so nobody knows whether the money went back. Do not press again: look at the gateway, then decide it in the open refunds.",
  "order_payment.no_excess_held": "There is nothing above the total for the gateway to give back.",
  "order_payment.return_exceeds_held":
    "No more than {held} is held that is to be given back by hand.",
  "order_payment.order_draft":
    "This order is still a draft. Finalise it before recording money against it.",
  "order_payment.order_ended":
    "This order has ended, so money can no longer be recorded against it.",
  "order_payment.effective_at_future": "A payment cannot have arrived in the future.",
  "order_payment.effective_at_too_old":
    "This shop allows dating a payment back by at most {maxDays} days.",
  "order_payment.order_closed":
    "This order is closed and belongs to a settled period. Reopen it before money moves on it.",
} as const;
