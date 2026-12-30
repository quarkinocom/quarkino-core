/** English catalog — orders (customer + admin) (M27 T27.8 batch C). */
export const enOrder: Readonly<Record<string, string>> = {
  "order.not_found": "Order not found.",
  "order.field_option.line_kind": "Kinds of item this shop sells",
  "order.line_kind_unknown": 'There is no kind of item called "{kind}" here.',
  "order.line_kind_unavailable":
    'Items of the kind "{kind}" cannot be sold or handled here right now: the feature that provides them is turned off.',
  "order.cancel_must_confirm":
    "Confirm that the order is to be cancelled. Orders are cancelled one at a time.",
  "order.deliveries_range_invalid":
    "Give a first and a last day, the last not before the first, at most {days} days in all.",
  "order.refund_one_at_a_time": "Refund orders one at a time, from each order's own page.",
  "order.invoice_after_paid": "An invoice is available once the order has been paid.",
  "order.invoice_not_issued_yet": "The invoice for this order has not been issued yet.",
  "order.invalid_eta": "Invalid estimated-delivery date.",
  "order.already_refunded": "This order has already been refunded.",
  "order.only_paid_refundable": "Only a paid order can be refunded.",
  "order.already_cancelled": "This order has already been cancelled.",
  "order.already_completed": "This order is complete and can no longer be cancelled.",
  "order.cancel_not_available":
    "This order can no longer be cancelled. Contact us if you need help with it.",
  "order.already_dispatched":
    "This order has already been dispatched and can no longer be cancelled — please use the returns flow.",
  "order.invalid_status_transition":
    "An order cannot go from {from} to {to}. From here it can go to: {allowed}.",
  // The data-driven workflow (M29 T29.13).
  "order.state_retired": "This order is in a state that no longer exists ({state}).",
  "order.transition_refused": "This order cannot be moved that way right now.",
  "order.state_moved":
    "Somebody else moved this order while you were working on it. Reload and try again.",
  "order.transition_not_yours": "That is not something you can do to this order.",
  "order.transition_not_manual": "That move happens automatically, not by hand.",
  "order.transition_capability_required": "You do not have permission to make that move.",
  "order.already_paid": "This order has already been paid.",
  "order.cancel_deposit_held":
    "Money has already arrived for this order, so it is not cancelled as unpaid. What was received has to be settled with the shop first.",
  "order.refund_return_by_hand_first":
    "{amount} of this payment can only be given back by hand. Give it back and record that first.",
  "order.cancel_refund_failed":
    "The payment provider did not confirm the refund, so your order is not cancelled. Contact the shop.",
  "order.cancel_reason_required": "Say why the order is cancelled.",
  "order.cancel_receipt_waiting":
    "A payment receipt for this order is waiting to be checked. Confirm or reject it before the order is cancelled.",
  // --- the workflow itself (admin) ---------------------------------------
  "order_workflow.no_initial_state": "This shop's order workflow has no starting state.",
  "order_workflow.multiple_initial_states": "Only one state can be the starting one ({detail}).",
  "order_workflow.state_not_found": "No such order state: {key}.",
  "order_workflow.transition_not_found": "No such order transition.",
  "order_workflow.state_in_use": "{count} order(s) are in this state — move them first.",
  "order_workflow.unreachable_state":
    'No route leads to "{detail}" — an order could never get there.',
  "order_workflow.draft_move_required":
    "Drafts need the move “{move}”: without it a draft could not be placed or given up, and would keep its pieces.",
  "order_workflow.duplicate_edge": "That move is already described ({detail}).",
  "order_workflow.invalid_graph": "This workflow does not hold together.",
  "order_workflow.invalid_key":
    '"{key}" is not a valid key (lower-case letters, digits and underscores).',
  "order_workflow.invalid_category": "That is not one of the available state categories.",
  "order_workflow.unbacked_meaning":
    "The state {state} says that its orders are {promise}, but {reason}",
  "order_workflow_word.promise.paid": "paid",
  "order_workflow_word.promise.refunded": "refunded",
  "order_workflow_word.effect_word.mark_paid":
    "Records the settlement on the order (payment status + paid-at)",
  "order_workflow_word.effect_word.refund_payment":
    "Refunds the settled payment at its gateway, before anything is written",
  "order_workflow_word.unbacked_move":
    "the move {move} into it lacks the effect “{effect}”. Add that effect to the move, or change the state.",
  "order_workflow_word.unbacked_start":
    "every order starts in it, so the effect “{effect}” never runs. Change the state, or start orders in another one.",
  "order_workflow_word.unbacked_entry":
    "orders can be created directly in it, so the effect “{effect}” never runs. Change the state, or do not create orders in it.",
  "order_workflow.unknown_effect": "Unknown workflow effect: {key}.",
  "order_workflow.unknown_event":
    'Unknown notification event in "{key}": this instance sends no event "{event}".',
  "order_workflow.effect_wrong_kind":
    '"{key}" is a {kind}-effect, so it does not belong in {field} — move it to {home}.',
  "order_workflow.unknown_capability": "Unknown capability: {key}.",
  // --- the seeded state labels -------------------------------------------
  "order_state.pending_payment": "Awaiting payment",
  "order_state.paid": "Paid",
  "order_state.handed_to_courier": "Handed to the courier",
  "order_state.shipped": "Shipped",
  "order_state.out_for_delivery": "Out for delivery",
  "order_state.delivered": "Delivered",
  "order_state.cancelled": "Cancelled",
  "order_state.refunded": "Refunded",
  "order_move.finalise_draft": "Order finalised",
  "order_move.abandon_draft": "Draft abandoned",
  "order_move.settle_payment": "Payment received",
  "order_move.hand_to_courier": "Handed to the courier",
  "order_move.ship": "Shipped",
  "order_move.out_for_delivery": "Out for delivery",
  "order_move.deliver": "Delivered",
  "order_move.cancel_unpaid": "Order cancelled",
  "order_move.cancel_paid": "Order cancelled",
  "order_move.refund": "Order refunded",
  // What a wallet statement calls the entries an order writes (M80 T80.3).
  "order.wallet_payment": "Order payment",
  "order.wallet_refund": "Order refund",
  "order.wallet_cashback": "Cashback",
  // Why an order was cancelled, as its customer is told: a ready reason, never
  // an operator's note.
  "order.cancellation_reason.customer_request": "You cancelled the order",
  "order.cancellation_reason.out_of_stock": "An item is no longer available",
  "order.cancellation_reason.payment_not_received": "The payment did not arrive in time",
  "order.cancellation_reason.superseded": "Replaced by a newer order",
  "order.cancellation_reason.shop_decision": "Cancelled by the shop",
};
