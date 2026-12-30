/**
 * What an order's history says about each event (#312).
 *
 * An `OrderEvent` keeps one of these keys and its values, and the text is made
 * when the event is read, in the reader's language. A row stored before keeps
 * its English `message` as it is. An operator's own note is never one of these:
 * it has a column of its own, and only operators read it (F-065).
 */
export const enOrderEvent = {
  "order.event.created": "Order placed ({orderNumber}).",
  "order.event.payment_failed": "Payment failed.",
  "order.event.payment_abandoned": "The customer left the payment page without paying.",
  "order.event.payment_received": "Payment received.",
  "order.event.payment_confirmed": "Payment confirmed.",
  "order.event.payment_recorded_at_desk": "Payment recorded at the desk.",
  "order.event.offline_payment_confirmed": "Offline payment confirmed.",
  "order.event.offline_payment_rejected": "Offline payment rejected.",
  "order.event.payment_cancelled_at_gateway": "The payment was cancelled at the gateway.",
  "order.event.payment_receipt_submitted": "Offline payment receipt submitted.",
  "order.event.nothing_to_pay": "Nothing to pay: the order was paid as soon as it was placed.",
  "order.event.paid_after_edit": "Nothing was left to pay after an edit: the order was paid.",
  "order.event.paid_from_store_credit": "Paid in full from store credit.",
  "order.event.refunded": "Payment refunded.",
  "order.event.partially_refunded": "Part of the payment was refunded at the gateway.",
  "order.event.payment_returned": "Money received by hand was given back.",
  "order.event.paid_above_total":
    "More was received than the order costs now. The difference is to be given back.",
  "order.event.excess_refunded": "What the card was charged above the new total was given back.",
  "order.event.refund_due": "Money received by hand has to be given back.",
  "order.event.added_piece_unavailable": "The added piece was not available to sell.",
  "order.event.pieces_unavailable_at_sale":
    "Some pieces were no longer available when the order was paid.",
  "order.event.invoice_not_issued": "The order was paid and no invoice could be issued for it.",
  "order.event.membership_not_activated":
    "The order was paid, and the membership was not activated: the buyer already holds another plan of its category.",
  "order.event.superseded": "Replaced by order {orderNumber}.",
  "order.event.superseded_by_checkout": "Superseded by a new checkout of the same cart.",
  "order.event.claimed_by_account": "The guest signed in; the order is their account's.",
  "order.event.finalised_at_desk": "Order finalised at the desk.",
  "order.event.draft_abandoned": "Draft abandoned.",
  "order.event.transition": "{label}.",
  "order.event.auto_transition": "Automatic: {label} after {minutes} minutes.",
} as const;
