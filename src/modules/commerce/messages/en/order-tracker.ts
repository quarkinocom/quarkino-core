/**
 * The customer-facing order tracker (M50 T50.8, #229).
 *
 * Its own domain file, and its own KEYS: `timeline.order.*` next door is what
 * an operator reads, and the two are deliberately worded differently. "Handed
 * to the courier" is a fulfilment fact; "On its way to you" is the same fact
 * told to the person waiting for it. Sharing one string would have made every
 * future change to either a change to both.
 *
 * Every key here is reachable by a customer, so nothing in it may name an
 * operator, quote a note or explain an internal reason.
 */
export const enOrderTracker = {
  "order_tracker.created": "Order placed",
  "order_tracker.pending_payment": "Waiting for payment",
  "order_tracker.paid": "Payment received",
  "order_tracker.payment_failed": "Payment did not go through",
  "order_tracker.payment_receipt_submitted": "Payment receipt received",
  "order_tracker.packed": "Packed",
  "order_tracker.handed_to_courier": "Handed to the courier",
  "order_tracker.shipped": "On its way to you",
  "order_tracker.out_for_delivery": "Out for delivery",
  "order_tracker.delivered": "Delivered",
  "order_tracker.cancelled": "Cancelled",
  "order_tracker.refunded": "Refunded",
  "order_tracker.claim_raised": "Return requested",
  "order_tracker.claim_received": "Return received",
  "order_tracker.claim_resolved": "Return resolved",
} as const;
