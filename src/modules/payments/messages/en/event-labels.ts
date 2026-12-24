/** English catalogue: the notification events' names, as the panel shows them (#20 D14). */
export const enPaymentsEventLabels: Readonly<Record<string, string>> = {
  "payments_event.payments.amount_mismatch.label":
    "A payment confirmation did not match its amount (ops)",
  "payments_event.payments.confirmed.label": "Payment confirmed",
  "payments_event.payments.needs_review.label": "A payment arrived and was not applied (ops)",
  "payments_event.payments.receipt_submitted.label":
    "A payment receipt is waiting for review (ops)",
  "payments_event.payments.rejected.label": "Payment receipt refused",
};
