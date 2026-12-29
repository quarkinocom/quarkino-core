/** English catalogue: the notification events' names, as the panel shows them (#20 D14). */
export const enPaymentsEventLabels: Readonly<Record<string, string>> = {
  "payments_event.payments.amount_mismatch.label":
    "A payment confirmation did not match its amount (ops)",
  "payments_event.payments.amount_mismatch.description":
    "When a payment is confirmed for another amount or currency than was asked; nothing is recorded as paid. Sent to the operations addresses.",
  "payments_event.payments.confirmed.label": "Payment confirmed",
  "payments_event.payments.confirmed.description":
    "When a payment is confirmed that no other message tells of, as an order's does. Sent to the payer.",
  "payments_event.payments.needs_review.label": "A payment arrived and was not applied (ops)",
  "payments_event.payments.needs_review.description":
    "When money arrives and what it was for cannot take it, for example because it was already paid. Sent to the operations addresses.",
  "payments_event.payments.receipt_submitted.label":
    "A payment receipt is waiting for review (ops)",
  "payments_event.payments.receipt_submitted.description":
    "When a payer sends a receipt or a bank reference that an operator has to confirm. Sent to the operations addresses.",
  "payments_event.payments.rejected.label": "Payment receipt refused",
  "payments_event.payments.rejected.description":
    "When an operator refuses a payment receipt. Sent to the payer, with the reason.",
};
