/**
 * English catalog — inventory depth, units, the movement ledger and the
 * waitlist (M38).
 *
 * One domain file for the whole milestone, which is what the parallel-milestone
 * protocol asks for: two sessions each adding a whole file cannot conflict, and
 * two sessions editing one shared file always can. The key PREFIXES still
 * follow the noun they belong to (`inventory.`, `stock.`, `waitlist.`) — the
 * file belongs to the milestone, the keys belong to their domain.
 */
export const enInventory: Readonly<Record<string, string>> = {
  // --- units of measure (T38.1a) --------------------------------------------
  "inventory.unit_concept_mismatch":
    "“{from}” measures {fromConcept} and “{to}” measures {toConcept} — these cannot be converted into one another.",
  "inventory.unit_conversion_inexact":
    "A whole number of “{to}” cannot express this quantity of “{from}” exactly. Record it in a unit that can.",
  "inventory.quantity_not_integer": "A quantity in “{unit}” must be a whole number of its unit.",
  // The same rule where the unit is not in hand — a ledger movement is checked
  // before anything is loaded. Placeholder-free on purpose: it is used as a
  // `details.fields` value, which is localised with the error's own params.
  "inventory.quantity_not_whole": "A quantity must be a whole number.",
  "inventory.quantity_not_a_number": "“{amount}” is not a quantity “{unit}” can be counted in.",
  "inventory.quantity_too_precise":
    "“{unit}” is counted to {decimals} decimal place(s); “{amount}” is finer than that.",
  "inventory.quantity_out_of_range": "Converting from “{from}” to “{to}” overflows a quantity.",
  "inventory.stop_sell_above_low_stock":
    "A stop-sell threshold cannot be above the low-stock one: selling would stop before anybody was warned.",
  "inventory.unit_not_found": "That product or product unit does not exist.",
  "inventory.waitlist_email_required":
    "Give an email address to be told when it is back, or sign in to an account with a phone number.",

  // --- variant options and per-quantity pricing (T38.1c) ---------------------
  "inventory.option_not_declared":
    "“{field}” is not one of the options this product's units vary by.",

  // --- a product's variants (M79 T79.3) ---------------------------------------
  "inventory.variant_required":
    "This product is sold by variant: choose one of its variants, or create one.",
  "inventory.variant_needs_option":
    "A variant names at least one of the options its product type offers.",
  "inventory.variant_axis_fixed":
    "This product's variants do not vary by this option. Its first variant decided which options it uses.",
  "inventory.variant_too_many_axes": "A product varies by at most {max} options.",
  "inventory.variant_limit": "A product has at most {max} variants on sale at once.",
  "inventory.variant_exists": "This product already has a variant with these option values.",
  "inventory.code_taken": "Another product unit already carries that code.",
  "inventory.unit_retired": "That variant has been retired and can no longer be changed.",
  "inventory.unit_not_a_variant":
    "That unit is the product itself, not a variant of it. Create a variant first.",
  "inventory.variant_in_use":
    "A cart or an order names this variant, so its option values can no longer change. Retire it and create another.",
  "inventory.option_image_invalid":
    "“{assetId}” is not a public image of this organisation's media library.",
  "inventory.sale_window_inverted": "The last day of sale cannot be before the first.",

  // --- the movement ledger and its vocabulary (T38.3a, T38.3b) --------------
  "inventory.movement_kind_unknown": "That is not a kind of stock movement this shop records.",
  "inventory.movement_sign_mismatch":
    "A movement of this kind cannot change stock in that direction.",
  "inventory.reason_not_declared": "That reason is not one this shop has declared.",
  "inventory.reason_kind_mismatch": "That reason belongs to a different kind of movement.",
  "inventory.reason_written_by_documents":
    "That reason is written by a stocktake, a reconciliation or an opening balance, with its document. Choose another reason for a figure you correct by hand.",
  "inventory.reason_not_an_operators":
    "That reason is written by a sale or a return, with its order. To correct a figure, use an adjustment reason.",
  "inventory.stock_below_zero": "That would take out more than the unit has in stock.",
  "inventory.reason_not_found": "That reason does not exist.",
  "inventory.reason_key_invalid": "A reason key is lower-case letters, digits and underscores.",
  "inventory.reason_key_taken": "Another reason already uses that key.",
  "inventory.reason_key_immutable": "A reason's key cannot change once it exists.",
  "inventory.reason_kind_immutable":
    "A reason's kind cannot change — movements are already filed under it.",
  "inventory.reason_in_use":
    "Movements already give this reason, so it cannot be deleted. Deactivate it instead.",
  "inventory.reason_system_required":
    "This reason is one the system writes; it can be renamed but not removed.",
  "inventory.transfer_same_location": "A transfer needs two different locations.",
  "inventory.location_key_taken": 'Another location already uses the key "{key}".',
  "inventory.location_is_the_default":
    "Stock that names no location is kept at the default one, so it stays in use.",
  "inventory.location_holds_stock":
    "This location still holds stock of {units} item(s). Move it to another location first.",
  "inventory.location_being_counted": "This location is being counted. Close the count first.",
  "inventory.location_retired": "That location is no longer used. Choose another.",
  "inventory.location_holds_less":
    "That location holds less than that. Choose the one the stock leaves.",
  "inventory.location_not_found": "That stock location does not exist in this organisation.",
  "inventory.no_default_location": "This organisation has no default stock location.",
  // --- serial-tracked items (T38.2a, T38.2b) --------------------------------
  "inventory.item_not_found": "That item does not exist.",
  "inventory.serial_in_several_organizations":
    "Several organisations hold a piece with that serial. Act as the organisation you mean and ask again.",
  "inventory.serial_taken": "Another item in this shop already has that serial.",
  "inventory.item_state_unchanged": "That item is already in that state.",
  "inventory.item_not_holdable": "That item cannot be held from its current state.",
  // Deliberately says nothing about whether the serial exists. An unknown
  // serial and one this shop has chosen not to describe get this same message.
  "inventory.serial_not_verified": "We cannot verify that serial.",

  // --- composites (T38.5a, T38.5b) ------------------------------------------
  "inventory.component_cycle": "A set cannot contain itself, directly or through its parts.",
  "inventory.component_too_deep": "Sets may nest at most {max} levels deep.",
  "inventory.component_quantity_positive": "A set must need at least one of each part.",

  // --- the back-in-stock waitlist (T38.6a) ----------------------------------

  // --- costing policy (M67 T67.1) -------------------------------------------
  "inventory.costing_method_unknown": "That is not a costing method this system computes.",
  "inventory.costing_method_backdated":
    "A costing method takes effect from a date after the one in force. Changing an earlier " +
    "period would restate figures that have already been reported.",
  "inventory.costing_window_unordered": "A window must end after it starts.",

  "inventory.cost_amount_invalid":
    "A cost is a whole number of minor units and cannot be negative.",
  "inventory.cost_rate_missing":
    "There is no exchange rate to the books' currency on or before that date, so this cost cannot " +
    "be expressed in it. Add the rate, or record the rate you were charged at.",

  "inventory.cost_not_on_outbound":
    "What stock cost when it left is worked out from the costing method, not supplied. Record the " +
    "cost on the movement that brought it in.",
  "inventory.item_cost_disagrees":
    "This piece already has an acquisition cost, and it is not the one on this movement. One " +
    "physical piece holds one cost.",

  "inventory.movement_not_found": "No such stock movement.",
  "inventory.cost_correction_needs_receipt":
    "Only a movement that brought stock in carries a recorded cost. What stock cost when it left " +
    "is worked out from the costing method.",

  // --- stocktake (M67 T67.4) -------------------------------------------------
  "inventory.stocktake_nothing_to_count": "There is nothing to count here.",
  "inventory.stocktake_units_not_countable":
    "Some of these units cannot be counted: they are not here, do not track a quantity, or are retired. They are listed in the answer.",
  "inventory.stocktake_counted_at_out_of_range":
    "A count cannot be dated in the future or before the stocktake was opened.",
  "inventory.stocktake_too_many": "A count holds at most 5000 units. Count in parts.",
  "inventory.stocktake_unit_already_counted":
    "Some of these units are already on an open count. Close or abandon it first, or count other units.",
  "inventory.stocktake_not_found": "No such stocktake.",
  "inventory.stocktake_not_open": "This stocktake is already closed.",
  "inventory.stocktake_count_invalid":
    "A counted quantity is a whole number and cannot be negative.",
  "inventory.stocktake_line_not_in_count":
    "That is not part of this stocktake. A line with no snapshot has no expected figure to " +
    "reconcile against.",

  // --- warranty registration (M67 T67.6) -------------------------------------
  // 🔒 ONE message for every refusal. An unknown serial, a serial that belongs
  // to another order, one somebody else registered and an unpaid order all get
  // this. Two distinguishable messages are a lookup service with extra steps.
  "inventory.warranty_not_verified":
    "We could not verify that serial against that order. Please check both and try again.",
  "inventory.warranty_too_many_attempts": "Too many attempts. Please try again later.",
  "inventory.warranty_not_found": "No warranty is registered for that piece.",
  "inventory.movement_kind.stock_in.label": "Received",
  "inventory.movement_kind.stock_in.meaning":
    "Goods that come in from outside: a delivery from a supplier, a piece bought in, or the stock you start with.",
  "inventory.movement_kind.sold_out.label": "Sold",
  "inventory.movement_kind.sold_out.meaning":
    "Goods that leave because a customer bought them. Recorded when the sale completes.",
  "inventory.movement_kind.returned_in.label": "Returned by a customer",
  "inventory.movement_kind.returned_in.meaning":
    "Goods a customer sent back that can be sold again.",
  "inventory.movement_kind.returned_to_supplier.label": "Returned to the supplier",
  "inventory.movement_kind.returned_to_supplier.meaning":
    "Goods sent back where they came from: faulty, wrong or unsold.",
  "inventory.movement_kind.written_off.label": "Written off",
  "inventory.movement_kind.written_off.meaning":
    "Goods that are gone: damaged, lost, expired or stolen. The reason says which.",
  "inventory.movement_kind.adjustment.label": "Correction",
  "inventory.movement_kind.adjustment.meaning":
    "A correction that makes the figure match what is really there, after a count or an earlier mistake. It may add or take away.",
  "inventory.reason_label.sale": "Sold to a customer",
  "inventory.reason_label.sale_cancelled": "Sale cancelled before dispatch",
  "inventory.reason_label.reconciliation": "Reconciliation correction",
  "inventory.reason_label.opening_balance": "Opening balance",
  "inventory.reason_label.delivery": "Supplier delivery",
  "inventory.reason_label.customer_return": "Customer return",
  "inventory.reason_label.faulty_to_supplier": "Returned to supplier as faulty",
  "inventory.reason_label.damaged": "Damaged",
  "inventory.reason_label.lost": "Lost",
  "inventory.reason_label.stolen": "Stolen",
  "inventory.reason_label.stocktake": "Stocktake correction",
  "inventory.reason_label.cost_correction": "Cost correction",
  "inventory.reason_label.correction": "Manual correction",
  "inventory.reason_label.transfer": "Transfer between locations",
};
