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
} as const;
