/**
 * English catalog — document numbering, legal documents, credit notes and the
 * returns/claims workflow (M40).
 *
 * One domain file for the whole milestone, per the parallel-milestone protocol.
 * The key PREFIXES still follow the noun they belong to (`numbering.`,
 * `invoice.`, `claim.`) — the file belongs to the milestone, the keys belong to
 * their domain.
 */
export const enInvoicing: Readonly<Record<string, string>> = {
  // --- document numbering (T40.4a / T40.4b) ---------------------------------
  "numbering.series_not_found": "That document-numbering series does not exist.",
  "numbering.void_reason_required":
    "Retiring a document number needs a reason — the audit reports it, and a void without one explains nothing.",
  "numbering.series_period_mismatch":
    "That series is already counting a different period, so its counter cannot be moved into this one.",

  "numbering.period_closed":
    "Series “{series}” has already moved past {period}. A number cannot be inserted into a closed period — a historical document keeps the number it was issued with.",

  // --- fiscal documents (T40.2a / T40.2c) -----------------------------------
  "invoice.document_not_found": "That document does not exist.",
  "invoice.snapshot_insufficient":
    "This order cannot produce a faithful invoice — it is missing {fields}. Nothing has been issued.",
  "invoice.credit_reference_required":
    "A credit note needs the reference of the refund it accompanies, so a replay issues one note rather than a second.",
  "invoice.nothing_left_to_credit":
    "This invoice has already been credited in full. Nothing further can be returned against it.",
  "invoice.credit_exceeds_invoice":
    "That would credit more than the invoice was issued for. At most {remaining} is left to return.",

  // --- returns and claims (T40.1) --------------------------------------------
  "claim.not_found": "That return does not exist.",
  "claim.reason_not_found": "That return reason is not available.",
  "claim.reason_key_invalid":
    "A key is lower-case letters, digits and underscores, and starts with a letter.",
  "claim.reason_key_taken": "There is a return reason with that key already.",
  "claim.reasons_are_the_instances":
    "The return reasons belong to the instance. Act in its main organisation to change them.",
  "claim.reason_system": "This reason ships with the system. Switch it off instead of deleting it.",
  "claim.reason_in_use":
    "Returns were raised for this reason. Switch it off instead of deleting it.",
  "claim.item_not_found": "That item is not on this return.",
  "claim.line_not_on_order": "That item is not on this order.",
  "claim.no_items": "A return needs at least one item.",
  "claim.quantity_positive": "A return quantity must be a whole number greater than zero.",
  "claim.quantity_exceeds_ordered": "You cannot return more of an item than you ordered.",
  "claim.item_already_claimed": "“{item}” is already on an open return for this order.",
  "claim.quantity_exceeds_unclaimed":
    "Only {remaining} of “{item}” can still be returned; the rest is already on a return.",
  "claim.order_not_paid": "This order has not been paid, so there is nothing to claim on it yet.",
  "claim.item_already_decided":
    "“{item}” has already been decided as {outcome}. Deciding it again would restock or refund it twice.",
  "claim.item_undecided":
    "Every item needs an outcome before this return can be finalised — {item} still has none.",
  "claim.evidence_required":
    "This reason needs a photograph or document before the return can be raised.",
  // 🔒 One message for every reason a cited file cannot be used — it is not
  // yours, it was uploaded for something else, it has been used already, or it
  // does not exist. Telling them apart would confirm to a caller holding a
  // guessed id that the file is there (#1022, #910).
  "claim.evidence_not_usable":
    "Upload your photographs to this order first, then raise the return — a file can only be used once.",
  "claim.rejection_reason_required":
    "Rejecting an item needs a reason — the customer is told what it says.",
  "claim.not_delivered":
    "A “{reason}” return can only be raised once the order has been delivered.",
  "claim.window_closed": "The {days}-day window for a “{reason}” return has closed for this order.",
  "claim.not_eligible": "This order cannot be returned under that reason.",
  "claim.decisions_closed": "This return is {state}, so its items can no longer be decided.",
  "claim.move_rejection_reason_required":
    "Say why the return is rejected: add a note, or give a reason on the item.",
  "withdrawal.note_condition": "Return the item unused and in the condition you received it.",
  "withdrawal.note_packaging":
    "Send it back in its original packaging, with any tags or seals intact, to keep your full refund.",
  "withdrawal.note_rights": "Your statutory rights as a customer are not affected by this return.",
  "claim.cancel_must_confirm": "Withdrawing a return has to be confirmed explicitly.",
  "claim.capability_required": "You do not have permission to work the returns queue.",
  "claim.transition_not_yours": "That is not a step a customer can take on a return.",
  "claim.transition_not_manual": "That step runs automatically and cannot be invoked by hand.",
  "claim.transition_capability_required": "You do not have permission to take that step.",
  "claim.transition_refused": "That step was refused.",
  "claim.state_moved":
    "Somebody else moved this return while you were working on it. Reload and try again.",
  "claim.invalid_transition":
    "A return cannot go from {from} to {to}. Available from here: {allowed}.",
  "claim.state_retired":
    "This return is in state “{state}”, which no longer exists in the process.",
  "claim.state_not_found": "There is no return state “{key}”.",
  "claim.no_initial_state": "The return process has no starting state.",
  "claim.effect_not_registered":
    "The return process names “{effect}” on {transition}, and nothing is registered under it.",

  // --- the seeded return vocabulary, so an owner's screen can translate it ---
  "claim.state.raised": "Raised",
  "claim.state.received": "Goods received",
  "claim.state.inspected": "Inspected",
  "claim.state.finalised": "Finalised",
  "claim.state.rejected": "Rejected",
  "claim.state.cancelled": "Cancelled",
  "claim.reason.withdrawal": "Right of withdrawal",
  "claim.reason.damaged": "Arrived damaged",
  "claim.reason.not_as_described": "Not as described",
  "claim.reason.authenticity": "Authenticity in question",
  "claim.reason.wrong_item": "Wrong item sent",

  // --- the rendered invoice page (T62.5, #316) ------------------------------
  // Labels on the PDF itself, so the page a buyer holds is in their language.
  "invoice.pdf.title_invoice": "Invoice",
  "invoice.pdf.title_credit_note": "Credit note",
  "invoice.pdf.issued": "Issued",
  "invoice.pdf.supplied": "Supplied",
  "invoice.pdf.due": "Due",
  "invoice.pdf.seller": "Seller",
  "invoice.pdf.buyer": "Bill to",
  "invoice.pdf.vat_number": "VAT no. {value}",
  "invoice.pdf.registration_number": "Reg. no. {value}",
  "invoice.pdf.col_item": "Item",
  "invoice.pdf.col_quantity": "Qty",
  "invoice.pdf.col_unit_price": "Unit price",
  "invoice.pdf.col_total": "Total",
  "invoice.pdf.subtotal": "Subtotal",
  "invoice.pdf.discount": "Discount",
  "invoice.pdf.shipping": "Shipping",
  "invoice.pdf.tax": "Tax",
  "invoice.pdf.grand_total": "Total due",
  "invoice.pdf.grand_total_credit": "Total credited",
  "invoice.pdf.amends": "Amends invoice {number}",
  "invoice.pdf.reason": "Reason: {reason}",
  "invoice.pdf.payment_reference": "Payment reference {value}",
  "invoice.pdf.page_of": "Page {page} of {total}",
  "invoice.pdf.content_hash": "Integrity {hash}",
};
