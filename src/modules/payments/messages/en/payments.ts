/**
 * English catalog — a payment for any module's record (M81 T81.8): what
 * `POST /me/payments`, the receipt routes and the operator's queue refuse
 * with. The `payments` namespace beside `payment`, which keeps the keys the
 * shop's routes have always answered with.
 */
export const enPayments: Readonly<Record<string, string>> = {
  "payments.payable_not_found": "There is nothing to pay for here.",
  "payments.payable_expired": "The time to pay for this has passed.",
  "payments.method_unavailable": "That payment method isn't available.",
  "payments.method_required": "Choose a payment method.",
  "payments.currency_not_supported": "That payment method can't take {currency}.",
  "payments.return_url_not_allowed": "That return address is not one this shop allows.",
  "payments.already_paid": "This has already been paid.",
  "payments.attempt_closed": "That payment attempt has ended. Start a new payment.",
  "payments.payment_not_found": "Payment not found.",
  "payments.not_awaiting_receipt": "This payment isn't waiting for a receipt.",
  "payments.not_cancellable": "This payment can no longer be cancelled.",
  "payments.receipt_not_recorded":
    "This receipt was sent by the payer, and opening it could not be recorded, so it was not opened. Try again in a moment.",
  "payments.receipt_not_found": "This payment has no receipt.",
  "payments.reject_reason_required": "Give a reason of 1 to 300 characters: the payer is shown it.",
};
