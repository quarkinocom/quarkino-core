/**
 * The order desk (M39) — everything an operator building an order for someone
 * else can be told.
 *
 * Its own domain file rather than more keys in `order.ts`: the desk is a whole
 * surface, and a milestone that adds a file cannot conflict with a milestone
 * that adds another one.
 */
export const enOrderDesk = {
  // The draft state's label, seeded onto `order_states.name_key`.
  "order_state.draft": "Draft",

  "order_desk.draft_not_found": "No draft order with that id.",
  "order_desk.not_a_draft": "That order is not a draft, so it cannot be built on.",
  "order_desk.lines_required": "A draft needs at least one line.",
  "order_desk.email_required": "A draft needs a customer's email address or phone number.",
  "order_desk.line_not_found": "No such line on this draft.",
  "order_desk.line_unavailable":
    "{reference} is no longer available and has been flagged on the draft.",
  "order_desk.query_too_short": "Type at least {min} characters to search.",
  "order_desk.consent_required":
    "Record the customer's acceptance — the channel and the exact text version — before finalising.",
  "order_desk.free_line_title_required": "A free line needs a title.",
  "order_desk.reason_required": "Say why — a reason is required.",
  "order_desk.free_line_negative": "A free line cannot be negative. Use an order discount instead.",
  "order_desk.tax_class_unknown": "There is no tax class called {taxClassKey}.",
  "order_desk.tax_class_not_applicable": "{taxClassKey} has no rate where this order is taxed.",
  "order_desk.free_line_over_bound":
    "Above the shop's limit of {maxUnit} per unit or {maxTotal} per line.",
  "order_desk.pricing_not_permitted": "You may not set prices on an order.",
  "order_desk.override_negative": "An agreed price cannot be negative.",
  "order_desk.version_required": "Send the version you read, as an If-Match header.",
  "order_desk.version_stale":
    "Somebody else changed this draft — you read version {expected}, it is now {actual}.",
  "order_desk.address_has_account":
    "{email} already has an account. Make the order out to the address itself: the customer sees it once they sign in.",
  "order_desk.phone_has_account":
    "{phone} already has an account. Make the order out to the number itself: the customer adds it to their account once they sign in.",
  "order_desk.phone_customer_exists": "{phone} already has an account — attach the order to it.",
  "order_desk.customer_exists": "{email} already has an account — attach the order to it.",
  "order_desk.effective_at_invalid": "That is not a date.",
  "order_desk.effective_at_future": "A sale cannot have happened in the future.",
  "order_desk.effective_at_too_old": "This shop allows backdating by at most {maxDays} days.",
  "order_desk.referrer_unknown": "No such person to credit the sale to.",
  "order_desk.suppression_not_permitted": "You may not silence a customer's notifications.",
  "order_desk.hold_not_found": "No such hold.",
  "order_desk.hold_ends_with_order":
    "This hold ends with its order, not on a date. Cancel the order to let the piece go.",
  "order_desk.hold_not_active": "That hold is no longer active.",
  "order_desk.hold_already_expired": "That hold has already expired — it cannot be extended.",
  "order_desk.hold_extension_invalid": "Say how many hours to extend by.",
  "order_desk.hold_extension_over_bound":
    "Beyond this shop's limits of {maxExtension}h per extension and {maxLifetime}h in total.",
  "order_desk.piece_already_on_draft": "That piece is already on this draft.",
  "order_desk.payment_amount_invalid": "Give a positive amount.",
  "order_desk.payment_exceeds_owed": "That is more than the {owed} still owed on this order.",
  "payment_link.not_found": "No such payment link.",
  "payment_link.unusable": "This payment link cannot be used.",
  "order_desk.edit_state_unknown":
    "This order is in a state the workflow no longer knows, so nothing can be edited.",
  "order_desk.edit_terminal": "This order is finished and cannot be edited.",
  "order_desk.finalise_required":
    "This draft becomes an order by being finalised, which records the consent and gives it its number.",
  "order_desk.coupon_lost":
    "The code {code} no longer applies, so the total has changed. Open the draft again, tell the customer, then finalise it.",
  "order_desk.adjustment_one_of": "Send either a percentage or an amount, and not both.",
  "order_desk.edit_draft":
    "This order is still a draft. Change it on the draft, where its pieces are held.",
  // What the customer is told an edit was, inside the "order edited" mail.
  "order_desk.edited_line_added": "added {title}",
  "order_desk.edited_line_removed": "removed {title}",
  "order_desk.edited_address": "corrected the delivery address",
  "order_desk.edit_lines_frozen": "The goods have left us — the lines can no longer change.",
  "order_desk.edit_address_frozen": "The courier already has this order.",
  "order_desk.edit_invoiced":
    "An invoice has been issued for this order; a credit note is needed before the total can change.",
  "order_desk.customer_not_found": "No customer with that id.",
  "order_desk.piece_unavailable":
    "{reference} is no longer available, so the draft was not changed.",
  "order_desk.piece_not_sellable": "{reference} cannot be sold.",
  "order_desk.piece_taken":
    "{reference} is held for somebody else or already sold, so nothing was changed.",
  "order_desk.draft_expired":
    "This draft's time is over, so it can no longer become an order. Start a new one.",
  "order_desk.hold_belongs_to_order":
    "{reference} is held by {orderNumber}, not by a basket. Take it off that order first.",
  // Handover — who received the goods, and when (M50 T50.7, #280).
  "order_desk.handover_not_placed":
    "An order that has not been placed cannot have been handed over.",
  "order_desk.handover_recipient_required": "Say who received the goods.",
  "order_desk.handed_over_at_invalid": "That is not a date.",
  "order_desk.handed_over_at_future": "Goods cannot have been handed over in the future.",
  "order_desk.handed_over_at_too_old": "This shop allows backdating by at most {maxDays} days.",
} as const;
