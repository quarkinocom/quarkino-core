/** English catalogue: the notification events' names, as the panel shows them (#20 D14). */
export const enCommerceEventLabels: Readonly<Record<string, string>> = {
  "commerce_event.cart.abandoned_reminder.label": "A basket was left behind",
  "commerce_event.cart.abandoned_reminder.description":
    "When somebody leaves things in a basket and does not come back. Marketing: sent only to a customer it may lawfully go to, or who agreed to it.",
  "commerce_event.catalog.favourite_back_in_stock.label": "A favourite came back (customer)",
  "commerce_event.catalog.favourite_back_in_stock.description":
    "When a product somebody marked as a favourite is back in stock. Sent to each of them, except those already on its waiting list.",
  "commerce_event.catalog.favourite_price_drop.label": "A favourite got cheaper (customer)",
  "commerce_event.catalog.favourite_price_drop.description":
    "When a product somebody marked as a favourite ends the day cheaper than the day before. Sent to each of them.",
  "commerce_event.claim.ageing.label": "Return is overdue (ops)",
  "commerce_event.claim.ageing.description":
    "When a return has stayed in one state longer than its limit. Sent to the operations addresses.",
  "commerce_event.claim.finalised.label": "Return finalised",
  "commerce_event.claim.finalised.description":
    "When a return is settled. Sent to the customer, with what is paid back and when to expect it.",
  "commerce_event.claim.raised.label": "Return raised",
  "commerce_event.claim.raised.description":
    "When a customer asks to return something. Sent to that customer, to confirm the request was received.",
  "commerce_event.claim.raised.ops.label": "Return raised (ops)",
  "commerce_event.claim.raised.ops.description":
    "When a new return comes in. Sent to the operations addresses.",
  "commerce_event.claim.received.label": "Returned goods received",
  "commerce_event.claim.received.description":
    "When returned goods arrive and are waiting to be inspected. Sent to the customer.",
  "commerce_event.claim.rejected.label": "Return rejected",
  "commerce_event.claim.rejected.description":
    "When a return is declined. Sent to the customer, with the reason.",
  "commerce_event.commerce.exchange_rate.stale.label": "Exchange rate stale (ops)",
  "commerce_event.commerce.exchange_rate.stale.description":
    "When the newest exchange rate of a currency is older than the settings allow. Sent to the operations addresses.",
  "commerce_event.commerce.order.discretionary_discount.label":
    "Discretionary discount given (ops)",
  "commerce_event.commerce.order.discretionary_discount.description":
    "When an operator sets a price of their own on an order. Sent to the operations addresses.",
  "commerce_event.commerce.sale_rules.changed.label": "Sale rules changed (ops)",
  "commerce_event.commerce.sale_rules.changed.description":
    "When an operator changes the sale rules of a content type. Sent to the operations addresses.",
  "commerce_event.commerce.shipping_rate.unquotable.label": "Shipping rate cannot be quoted (ops)",
  "commerce_event.commerce.shipping_rate.unquotable.description":
    "When a shipping rate is in a currency that cannot be converted, so its option is missing at checkout. Sent to the operations addresses.",
  "commerce_event.commerce.stock.drift.label": "Stock figure disagrees with the ledger (ops)",
  "commerce_event.commerce.stock.drift.description":
    "When the stock figure of an item does not match the record of its movements. Sent to the operations addresses.",
  "commerce_event.commerce.stock.low.label": "Stock running low (ops)",
  "commerce_event.commerce.stock.low.description":
    "When the stock of an item falls to its low-stock threshold or below. Sent to the operations addresses.",
  "commerce_event.commerce.tax_rate.expiring.label": "Tax rate expiring (ops)",
  "commerce_event.commerce.tax_rate.expiring.description":
    "When a tax rate is about to end and none follows it. Sent to the operations addresses.",
  "commerce_event.customer.dormant_reminder.label": "A customer has not bought in a long time",
  "commerce_event.customer.dormant_reminder.description":
    "When a customer has not bought for a long time. Marketing: sent only to a customer who may be written to.",
  "commerce_event.inventory.back_in_stock.label": "Back in stock (customer)",
  "commerce_event.inventory.back_in_stock.description":
    "When a product is in stock again. Sent to the people who asked to be told, the earliest first, and no more of them than there are pieces.",
  "commerce_event.invoice.overdue.label": "Invoice overdue",
  "commerce_event.invoice.overdue.description":
    "When an invoice with payment terms passes its due date unpaid. Sent to the buyer.",
  "commerce_event.membership.allowance_low.label": "Your allowance is nearly used up",
  "commerce_event.membership.allowance_low.description":
    "When a member has nearly used up what their membership includes. Once for each time. Sent to that member.",
  "commerce_event.membership.auto_renew_off.label": "Automatic renewal is off",
  "commerce_event.membership.auto_renew_off.description":
    "When a member switches automatic renewal off. Sent to that member, with the date the membership ends.",
  "commerce_event.membership.charge_failed.label": "A renewal charge failed, and will be retried",
  "commerce_event.membership.charge_failed.description":
    "When an automatic renewal charge fails and will be tried again. Sent to the member, with the date of the next try.",
  "commerce_event.membership.charge_failed_final.label": "A renewal could not be taken",
  "commerce_event.membership.charge_failed_final.description":
    "When a renewal could not be charged after the last try, and the grace period begins. Sent to the member, asking for another card.",
  "commerce_event.membership.charge_upcoming.label": "A renewal charge is coming",
  "commerce_event.membership.charge_upcoming.description":
    "Some days before a renewal is charged automatically. Sent to the member.",
  "commerce_event.membership.expired.label": "Your membership has ended",
  "commerce_event.membership.expired.description":
    "When the grace period of a membership ends without a renewal. Sent to the member.",
  "commerce_event.membership.expiring.label": "Your membership is ending soon",
  "commerce_event.membership.expiring.description":
    "Some days before a membership ends. Sent to the member.",
  "commerce_event.membership.grace_started.label": "Your membership is in its grace period",
  "commerce_event.membership.grace_started.description":
    "When a membership passes its end date and its grace period begins. Sent to the member, with when access stops.",
  "commerce_event.membership.granted.label": "A membership was given to you",
  "commerce_event.membership.granted.description":
    "When an operator gives a customer a membership without payment. Sent to that customer, with the reason.",
  "commerce_event.membership.invoice_not_issued.ops.label": "A paid renewal has no invoice (ops)",
  "commerce_event.membership.invoice_not_issued.ops.description":
    "When a renewal was charged and its invoice could not be issued; it is tried again. Sent to the operations addresses.",
  "commerce_event.membership.mandate_changed.label": "The card we charge has changed",
  "commerce_event.membership.mandate_changed.description":
    "When the card a membership is charged to is added, replaced or can no longer be charged. Sent to the member.",
  "commerce_event.membership.new_member.ops.label": "A new member joined",
  "commerce_event.membership.new_member.ops.description":
    "When somebody takes a membership. Sent to the operations addresses.",
  "commerce_event.membership.not_activated.ops.label": "A paid membership was not activated (ops)",
  "commerce_event.membership.not_activated.ops.description":
    "When a membership was paid for and not activated, because the buyer already holds another plan of its category. Sent to the operations addresses.",
  "commerce_event.membership.renewal_failed.ops.label": "A renewal could not be taken",
  "commerce_event.membership.renewal_failed.ops.description":
    "When a renewal could not be charged after the last try. Sent to the operations addresses.",
  "commerce_event.membership.renewed.label": "Your membership was renewed",
  "commerce_event.membership.renewed.description":
    "When a membership is renewed. Sent to the member, with the new end date.",
  "commerce_event.membership.revoked.label": "A membership was withdrawn",
  "commerce_event.membership.revoked.description":
    "When an operator withdraws a membership that was given. Sent to the member, with the reason.",
  "commerce_event.order.cancelled.label": "Order cancelled",
  "commerce_event.order.cancelled.description":
    "When an order is cancelled. Sent to the customer, with a note about the refund if it was paid.",
  "commerce_event.order.confirmation.label": "Order confirmation",
  "commerce_event.order.confirmation.description": "When an order is paid. Sent to the customer.",
  "commerce_event.order.delivered.label": "Order delivered",
  "commerce_event.order.delivered.description":
    "When an order is marked as delivered. Sent to the customer.",
  "commerce_event.order.download_ready.label": "Order download ready",
  "commerce_event.order.download_ready.description":
    "When a file bought without an account is ready. Sent to the buyer, with the link to it.",
  "commerce_event.order.edited.label": "Order edited",
  "commerce_event.order.edited.description":
    "When an operator changes an order after it was placed. Sent to the customer.",
  "commerce_event.order.handed_to_courier.label": "Order handed to courier",
  "commerce_event.order.handed_to_courier.description":
    "When an order is handed to the courier. Sent to the customer.",
  "commerce_event.order.invoice_not_issued.ops.label": "A paid order has no invoice (ops)",
  "commerce_event.order.invoice_not_issued.ops.description":
    "When an order is paid and its invoice cannot be issued, or it is finished without one. Sent to the operations addresses.",
  "commerce_event.order.out_for_delivery.label": "Order out for delivery",
  "commerce_event.order.out_for_delivery.description":
    "When an order is on its way for the final delivery. Sent to the customer.",
  "commerce_event.order.paid.ops.label": "New paid order (ops)",
  "commerce_event.order.paid.ops.description":
    "When a new order is paid. Sent to the operations addresses.",
  "commerce_event.order.placed.label": "Order placed",
  "commerce_event.order.placed.description":
    "When an order is placed, before it is paid. Sent to the customer.",
  "commerce_event.order.refunded.label": "Order refunded",
  "commerce_event.order.refunded.description":
    "When the money of an order is paid back. Sent to the customer.",
  "commerce_event.order.shipped.label": "Order shipped",
  "commerce_event.order.shipped.description":
    "When an order is shipped. Sent to the customer, with the tracking code and the expected date.",
  "commerce_event.order.state_changed.label": "Order state changed (generic)",
  "commerce_event.order.state_changed.description":
    "When an order moves to a state whose workflow step is set to send this message. Sent to the customer.",
  "commerce_event.order.unpaid_reminder.label": "An order is waiting to be paid",
  "commerce_event.order.unpaid_reminder.description":
    "When an order was placed and is still not paid, at the times in the settings and before it is cancelled by itself. Sent to the customer.",
  "commerce_event.order.withdrawal.label": "Withdrawal request received",
  "commerce_event.order.withdrawal.description":
    "When a customer asks to withdraw from a delivered order within the legal period. Sent to that customer, to confirm the request was received.",
  "commerce_event.reservation.expiring.label": "A held piece is about to be released",
  "commerce_event.reservation.expiring.description":
    "When a piece held for somebody is about to be released and has not been bought. Sent to the person it is held for.",
};
