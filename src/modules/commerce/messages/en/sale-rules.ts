/** English catalog — sale rules (M29 T29.2). */
export const enSaleRules: Readonly<Record<string, string>> = {
  "sale_rules.rules_are_the_instances":
    "Sale rules are shared by every organisation, so only the instance's own team, or somebody whose permission covers every organisation, can change them.",
  // Panel-level availability.
  "sale_rules.not_enabled": "“{type}” is not a shop content type.",
  "sale_rules.stale_write": "These rules changed since you loaded them — reload and try again.",
  "sale_rules.panel_forbidden": "You do not have permission to change these rules: {fields}.",
  "sale_rules.type_is_a_shop": "whether this content type is a shop",
  "sale_rules.panel_unavailable": "This rule belongs to a module that is turned off.",
  // Field-level reasons. These ride in `details.fields`, one message per field,
  // so they are intentionally parameter-free — the form descriptor already
  // tells the client the limits.
  "sale_rules.field_unknown": "This is not a known rule.",
  "sale_rules.field_unavailable": "This rule is unavailable until the option it depends on is set.",
  "sale_rules.field_not_writable": "This is informational and cannot be changed.",
  "sale_rules.field_required": "This rule needs a value.",
  "sale_rules.field_invalid_type": "This value is not the right kind for this rule.",
  "sale_rules.field_not_integer": "This value must be a whole number.",
  "sale_rules.field_out_of_range": "This value is outside the allowed range.",
  "sale_rules.field_too_long": "This value is too long.",
  "sale_rules.field_invalid_format": "This value has an invalid format.",
  "sale_rules.field_invalid_option": "This is not one of the available choices.",
  "sale_rules.field_too_many_items": "Too many items were selected.",
  "sale_rules.field_duplicate_item": "The same item was selected more than once.",
  "sale_rules.reservation.title": "Reserve the piece",
  "sale_rules.reservation.description":
    "How long a piece is held for a customer before it returns to the collection.",
  "sale_rules.reservation.enabled": "Allow customers to reserve a piece",
  "sale_rules.reservation.enabled_hint":
    "Turning this off hides the reserve action; existing holds still run to their own expiry.",
  "sale_rules.reservation.ttl_hours": "Hold duration (hours)",
  "sale_rules.reservation.ttl_hours_hint":
    "Each hold snapshots its own expiry, so changing this never moves a hold already placed.",
  "sale_rules.reservation.max_extension_hours": "Maximum single extension (hours)",
  "sale_rules.reservation.max_extension_hours_hint":
    "The most an operator may add to a hold in one go. The lifetime below is the bound that actually matters.",
  "sale_rules.reservation.max_lifetime_hours": "Maximum total hold (hours)",
  "sale_rules.reservation.max_lifetime_hours_hint":
    "Counted from when the hold was placed. An indefinitely extendable hold on a one-of-one piece blocks every other customer.",
  "sale_rules.reservation.expiry_notice_hours":
    "Warn the holder this long before it expires (hours)",
  "sale_rules.reservation.expiry_notice_hours_hint":
    "Zero turns the notice off — a shop that does not want to chase does not have to.",
  "sale_rules.digital.title": "Downloads",
  "sale_rules.digital.description": "The terms a purchased file is delivered on.",
  "sale_rules.digital.download_limit": "Downloads per purchase",
  "sale_rules.digital.download_limit_hint":
    "How many times a buyer may fetch the file. A buyer who changes device needs a few.",
  "sale_rules.digital.download_window_hours": "Download window (hours)",
  "sale_rules.digital.download_window_hours_hint":
    "Counted from the purchase. After it the link stops working.",
  "sale_rules.digital.license_note": "Licence note",
  "sale_rules.digital.license_note_hint": "Shown to the buyer with the file.",
  "sale_rules.digital.require_account": "Only with an account",
  "sale_rules.digital.require_account_hint": "A guest cannot come back for a file they lost.",
  "sale_rules.order_desk.title": "Order desk",
  "sale_rules.order_desk.description":
    "What an operator taking a sale by hand may enter: how long a draft lives, what an arbitrary line may be worth, and how far back a sale may be dated.",
  "sale_rules.order_desk.draft_ttl_hours": "Draft expires after (hours)",
  "sale_rules.order_desk.draft_ttl_hours_hint":
    "A draft holds stock. Each one snapshots its own expiry, so changing this never moves a draft already open.",
  "sale_rules.order_desk.free_line_max_unit_cents": "Maximum for one arbitrary line",
  "sale_rules.order_desk.free_line_max_unit_cents_hint":
    "Beyond this a separate permission is required and the override is recorded against the line. Set it generously — a bound every operator has to override is not a bound.",
  "sale_rules.order_desk.free_line_max_total_cents": "Maximum for all arbitrary lines on one order",
  "sale_rules.order_desk.free_line_max_total_cents_hint":
    "The same rule applied to the order as a whole, so a large amount cannot be split into small lines.",
  "sale_rules.order_desk.backdate_max_days": "Backdate a sale by at most (days)",
  "sale_rules.order_desk.backdate_max_days_hint":
    "A sale agreed on Friday and entered on Monday belongs to Friday. Set it to zero to switch backdating off entirely.",
  "sale_rules.currencies.title": "Shop currencies",
  "sale_rules.currencies.description":
    "Which currency this shop prices in, and which others its storefront may display.",
  "sale_rules.currencies.pricing_enabled": "This shop has prices",
  "sale_rules.currencies.pricing_enabled_hint":
    "Turn off for a catalogue that is browsed but not sold — prices disappear from public reads.",
  "sale_rules.currencies.main": "Pricing currency",
  "sale_rules.currencies.main_hint":
    "Prices are authored and charged in this currency. Leave empty to use the instance default.",
  "sale_rules.currencies.display": "Display currencies",
  "sale_rules.currencies.display_hint":
    "Shown as an approximate conversion alongside the price; never used to charge.",
  "sale_rules.currencies.display_mode": "Show prices as",
  "sale_rules.currencies.display_mode_incl": "Tax included",
  "sale_rules.currencies.display_mode_excl": "Tax excluded",
  "sale_rules.currencies.display_mode_both": "Both",
  "sale_rules.tax.title": "Tax rules",
  "sale_rules.tax.description":
    "How this shop relates to tax. The percentages themselves live in dated rates, per destination.",
  "sale_rules.tax.behavior": "Prices are",
  "sale_rules.tax.behavior_hint":
    "This decides what a stored price MEANS — changing it changes every displayed total.",
  "sale_rules.tax.behavior_none": "Untaxed",
  "sale_rules.tax.behavior_inclusive": "Tax included in the price",
  "sale_rules.tax.behavior_exclusive": "Tax added at checkout",
  "sale_rules.tax.default_class": "Default tax class",
  "sale_rules.tax.default_class_hint": "Used by any product that does not pin its own class.",
  "sale_rules.tax.address_basis": "Tax is decided by",
  "sale_rules.tax.address_basis_hint":
    "Destination is the EU default; origin suits a domestic-only shop below the threshold.",
  "sale_rules.tax.basis_destination": "Where it ships to",
  "sale_rules.tax.basis_origin": "Where we sell from",
  "sale_rules.tax.basis_billing": "The billing address",
  "sale_rules.tax.shipping_basis": "Shipping is taxed",
  "sale_rules.tax.shipping_basis_hint": "How the delivery fee itself is treated.",
  "sale_rules.tax.shipping_proportional": "In proportion to the items",
  "sale_rules.tax.shipping_highest": "At the highest item rate",
  "sale_rules.tax.shipping_own_class": "At its own class",
  "sale_rules.tax.shipping_none": "Not at all",
  "sale_rules.tax.rounding": "Rounding",
  "sale_rules.tax.rounding_hint":
    "Rounding each line, or once over the order, can differ by a cent.",
  "sale_rules.tax.rounding_per_line": "Per line",
  "sale_rules.tax.rounding_per_order": "Per order",
  "sale_rules.tax.discount_treatment": "Discounts apply",
  "sale_rules.tax.discount_treatment_hint": "Whether a discount reduces the taxable amount.",
  "sale_rules.tax.discount_before": "Before tax",
  "sale_rules.tax.discount_after": "After tax",
  "sale_rules.tax.exempt_terms": "Tax-free categories",
  "sale_rules.tax.exempt_terms_hint":
    "Items in these categories are counted in the net total but not taxed.",
  "sale_rules.tax.basis_shipping": "The shipping address only",
  "sale_rules.tax.origin_country": "We sell from",
  "sale_rules.tax.origin_country_hint":
    "The two-letter country of your establishment. Leave empty and every sale is treated as domestic — nothing is zero-rated for export or reverse charge.",
  "sale_rules.tax.digital_evidence": "For downloads and services, the customer is",
  "sale_rules.tax.digital_evidence_hint":
    "A download has no delivery address, so the customer's country is concluded from evidence.",
  "sale_rules.tax.ip_country_header": "Request header carrying the visitor's country",
  "sale_rules.tax.ip_country_header_hint":
    "The header your CDN or proxy sets to the visitor's two-letter country (Cloudflare: CF-IPCountry). It is the second piece of evidence for downloads and services. Leave empty if nothing in front of the site sets one.",
  "sale_rules.tax.evidence_two_matching": "Where two pieces of evidence agree",
  "sale_rules.tax.evidence_prefer_billing": "Wherever they are billed",
  "sale_rules.tax.reverse_charge": "Reverse-charge business customers abroad",
  "sale_rules.tax.reverse_charge_hint":
    "Charge no tax to a business in another member state whose VAT number has been confirmed. An unconfirmed number is always taxed.",
  "sale_rules.tax.export_zero_rated": "Charge no tax on exports",
  "sale_rules.tax.export_zero_rated_hint":
    "Sales leaving the tax area are zero-rated; the buyer pays any import duties.",
  "sale_rules.tax.micro_business": "We are under the cross-border threshold",
  "sale_rules.tax.micro_business_hint":
    "Small sellers tax at their own country's rate instead of the customer's. In the EU this is allowed only below €10,000 a year of cross-border sales to consumers; above it, leave this off, and downloads and services are taxed where the customer is.",
  "sale_rules.tax.zero_rated_keeps_gross": "Keep the same price when tax is not charged",
  "sale_rules.tax.zero_rated_keeps_gross_hint":
    "Off by default: with tax-inclusive prices, a zero-rated sale should cost the buyer less, not earn the shop the tax it never pays.",
  // Campaigns (T29.11)
  "sale_rules.campaigns.title": "Special sales",
  "sale_rules.campaigns.description":
    "Scheduled price reductions that apply on their own — no code to type.",
  "sale_rules.campaigns.enabled": "Run special sales",
  "sale_rules.campaigns.enabled_hint":
    "With this off, no campaign affects a price, whatever is scheduled.",
  "sale_rules.campaigns.stackable_default": "Let sales combine by default",
  "sale_rules.campaigns.stackable_default_hint":
    "Off is the safe answer: two overlapping sales would otherwise compound.",
  "sale_rules.campaigns.max_discount": "Most the sales on a product may take off",
  "sale_rules.campaigns.max_discount_hint":
    "No percentage above it can be saved, and sales that stack never take off more than it together. A single sale to a fixed price may go lower.",
  // Coupons (T29.12)
  "sale_rules.coupons.title": "Discount codes",
  "sale_rules.coupons.description":
    "Codes a customer types in. How many one basket may carry, and how they combine.",
  "sale_rules.coupons.max_per_cart": "Codes per basket",
  "sale_rules.coupons.max_per_cart_hint":
    "Zero turns codes off. Above one, codes compound: each takes its share of what the one before it left.",
  // General (T29.16)
  "sale_rules.general.title": "General",
  "sale_rules.general.description": "Shop-wide basics: the category root and availability alerts.",
  "sale_rules.general.root_category": "Root category",
  "sale_rules.general.root_category_hint":
    "The term this shop's categories hang under. Unset means the whole tree.",
  "sale_rules.general.availability_alert": "Alert on availability changes",
  "sale_rules.general.availability_alert_hint":
    "Notify operations when a piece moves to reserved or sold.",
  // Product code (T29.16)
  "sale_rules.product_code.title": "Product codes",
  "sale_rules.product_code.description":
    "Whether a new piece is given a code automatically, and the prefix it wears.",
  "sale_rules.product_code.auto_generate": "Generate a code automatically",
  "sale_rules.product_code.auto_generate_hint":
    "Off leaves the code to you. On mints a unique one on create when none is set.",
  "sale_rules.product_code.prefix": "Code prefix",
  "sale_rules.product_code.prefix_hint":
    "Prepended to every generated code, e.g. “ACME” gives “ACME-7Q3K9F”. Uppercase, digits and hyphen only.",
  // Inventory (T29.16)
  "sale_rules.inventory.title": "Inventory control",
  "sale_rules.inventory.description":
    "Whether availability is tracked, and whether each piece is one of one.",
  "sale_rules.inventory.transitions_enabled": "Track availability",
  "sale_rules.inventory.transitions_enabled_hint":
    "Off stops holding pieces at all — nothing moves in_stock → reserved → sold.",
  "sale_rules.inventory.one_of_one": "Each piece is unique",
  "sale_rules.inventory.one_of_one_hint": "A sold piece can never be sold again.",
  // Fulfillment (T29.16)
  "sale_rules.fulfillment.title": "Order processing",
  "sale_rules.fulfillment.description": "Which order workflow this shop runs, and its time limits.",
  "sale_rules.fulfillment.workflow": "Order workflow",
  "sale_rules.fulfillment.workflow_hint": "Unset uses the instance's default workflow.",
  "sale_rules.fulfillment.finalize_limit_hours": "Finalise within (hours)",
  "sale_rules.fulfillment.finalize_limit_hours_hint": "0 means no limit.",
  "sale_rules.fulfillment.auto_cancel_hours": "Auto-cancel unpaid after (hours)",
  "sale_rules.fulfillment.auto_cancel_hours_hint": "0 means never auto-cancel.",
  // Payment (T29.16)
  "sale_rules.payment.title": "Payment",
  "sale_rules.payment.description": "The payment options a customer sees, and the re-pay window.",
  "sale_rules.payment.methods": "Shown payment methods",
  "sale_rules.payment.methods_hint": "Which options the checkout offers.",
  "sale_rules.payment.method_card": "Card",
  "sale_rules.payment.method_bank_transfer": "Bank transfer",
  "sale_rules.payment.method_cash_on_delivery": "Cash on delivery",
  "sale_rules.payment.repay_limit_minutes": "Re-pay window (minutes)",
  "sale_rules.payment.repay_limit_minutes_hint":
    "How long an unpaid order stays open for a second attempt.",
  // Shipping (T29.16)
  "sale_rules.shipping.title": "Shipping methods",
  "sale_rules.shipping.description":
    "Whether this shop ships, which methods it allows, and its free-shipping rule.",
  "sale_rules.shipping.active": "Shipping is active",
  "sale_rules.shipping.active_hint":
    "Off removes every shipping offer and refuses checkout with one.",
  "sale_rules.shipping.allowed_methods": "Allowed methods",
  "sale_rules.shipping.allowed_methods_hint": "Empty allows every enabled method.",
  "sale_rules.shipping.free_threshold_basis": "Free shipping threshold counts",
  "sale_rules.shipping.free_threshold_basis_hint":
    "Whether a “free over” amount is reached by the basket before or after its discount codes.",
  "sale_rules.shipping.free_threshold_before_discount": "The basket before discounts",
  "sale_rules.shipping.free_threshold_after_discount": "The basket after discounts",
  // Customer (T29.16)
  "sale_rules.customer.title": "Customer",
  "sale_rules.customer.description": "Who may check out and what they must provide.",
  "sale_rules.customer.allow_guest_checkout": "Allow guest checkout",
  "sale_rules.customer.allow_guest_checkout_hint":
    "Off requires a signed-in account to place an order.",
  "sale_rules.customer.required_fields": "Required details",
  "sale_rules.customer.required_fields_hint":
    "Fields the customer must supply before an order is placed.",
  "sale_rules.customer.field_first_name": "First name",
  "sale_rules.customer.field_last_name": "Last name",
  "sale_rules.customer.field_company": "Company",
  "sale_rules.customer.field_phone": "Phone",
  "sale_rules.customer.default_group": "Default customer group",
  "sale_rules.customer.default_group_hint":
    "The price list an unsegmented buyer sees. Unset means retail.",
  // Invoice (T29.16)
  "sale_rules.invoice.title": "Invoice",
  "sale_rules.invoice.description":
    "Whether invoices are issued, their number prefix and legal note.",
  "sale_rules.invoice.enabled": "Issue invoices",
  "sale_rules.invoice.enabled_hint": "Off places orders without generating an invoice.",
  "sale_rules.invoice.number_prefix": "Number prefix",
  "sale_rules.invoice.number_prefix_hint":
    "Prepended to every invoice number. Uppercase, digits and hyphen only.",
  "sale_rules.invoice.legal_note": "Legal note",
  "sale_rules.invoice.legal_note_hint":
    "Free text printed on every invoice — the place for reverse-charge or export wording.",
  // Wallet (T29.17)
  "sale_rules.wallet.title": "Customer wallet",
  "sale_rules.wallet.description": "Store credit: paying with it, refunds to it, and cashback.",
  "sale_rules.wallet.usable_at_checkout": "Allow paying with wallet",
  "sale_rules.wallet.usable_at_checkout_hint":
    "Off keeps wallets as a refund destination only — no spending at checkout.",
  "sale_rules.wallet.refundable": "Refund to wallet",
  "sale_rules.wallet.refundable_hint": "Send a refund back as store credit instead of to the card.",
  "sale_rules.wallet.cashback_enabled": "Pay cashback",
  "sale_rules.wallet.cashback_enabled_hint":
    "Credit a share of an order back to the buyer's wallet.",
  "sale_rules.wallet.cashback_percent": "Cashback rate",
  "sale_rules.wallet.cashback_percent_hint":
    "Percent of the net paid amount, credited once per order.",
  "sale_rules.wallet.cashback_state": "Credited when the order is",
  "sale_rules.wallet.cashback_state_hint":
    "The workflow state that triggers the credit — usually once delivered.",
  "sale_rules.wallet.conversion_fee_percent": "Currency conversion fee",
  "sale_rules.wallet.conversion_fee_percent_hint":
    "Percent charged when a customer converts between their wallets of different currencies. 0 = free.",
};
