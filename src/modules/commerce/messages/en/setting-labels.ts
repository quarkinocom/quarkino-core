/** English catalogue: the settings' labels, option labels and group headings (#20 D14). */
export const enCommerceSettingLabels: Readonly<Record<string, string>> = {
  "commerce_setting.best_selling_window_days.label":
    "Days of paid orders the best-selling sort counts (1 to 365)",
  "commerce_setting.checkout_auto_reserve.label":
    "(Deprecated — see Sale Rules) Reserve pieces automatically at checkout",
  "commerce_setting.checkout_guest_contact.label": "What a guest checkout asks for",
  "commerce_setting.checkout_guest_contact.option.email": "An email",
  "commerce_setting.checkout_guest_contact.option.either": "An email or a phone number",
  "commerce_setting.checkout_guest_contact.option.phone": "A phone number",
  "commerce_setting.checkout_guest_enabled.label":
    "(Deprecated — see Sale Rules) Allow guest checkout (no account)",
  "commerce_setting.commerce_discretionary_discount_alert.label":
    "Alert ops when an operator gives a discretionary discount",
  "commerce_setting.commerce_exchange_rate_stale_alert.label":
    "Alert ops when an exchange rate has gone stale",
  "commerce_setting.commerce_sale_rules_changed_alert.label":
    "Alert ops when the sale rules are changed",
  "commerce_setting.commerce_shipping_rate_unquotable_alert.label":
    "Alert ops when a shipping method cannot quote a rate",
  "commerce_setting.commerce_stock_drift_alert.label":
    "Alert ops when counted stock and recorded stock drift apart",
  "commerce_setting.commerce_stock_low_alert.label": "Alert ops when a product runs low",
  "commerce_setting.commerce_tax_rate_expiring_alert.label":
    "Alert ops when a tax rate is about to end with no successor",
  "commerce_setting.commerce_tax_rate_expiring_days.label":
    "Days ahead that alert looks (1 or more)",
  "commerce_setting.group.commerce_warranty": "Warranty",
  "commerce_setting.inventory_serial_verification_enabled.label":
    "Anyone may check a serial number is genuine (public)",
  "commerce_setting.inventory_serial_verification_fields.label":
    'What that check tells beyond "genuine" (productTitle, condition, acquiredAt, state; comma-separated)',
  "commerce_setting.membership_allowance_low_percent.label":
    "Tell a member their allowance is running low at this percentage left (0 to 100)",
  "commerce_setting.membership_charge_notice_days.label":
    "Days before a renewal charge that the member is told of it (0 or more)",
  "commerce_setting.membership_dunning_attempts.label":
    "Renewal attempts in all, the first included (1 or more)",
  "commerce_setting.membership_dunning_spacing_days.label":
    "Days to wait before each further renewal attempt (comma-separated whole numbers; the last repeats)",
  "commerce_setting.membership_grace_days.label":
    "Days a lapsed membership keeps its access (0 or more)",
  "commerce_setting.membership_lapse_threshold_days.label":
    "Days unpaid before a membership lapses (0 or more)",
  "commerce_setting.order_close_after_days.label":
    "Close finished orders after (days) — 90 recommended, empty means close by hand only",
  "commerce_setting.order_number_format.label": "How new orders are numbered",
  "commerce_setting.order_number_format.option.digits":
    "Eight random digits, easy to read out and type",
  "commerce_setting.order_number_format.option.sequence":
    "The prefix, the year, a running count and five characters",
  "commerce_setting.order_number_prefix.label":
    "Prefix of an order number with a running count (capital letters, digits and hyphens); eight-digit numbers have none",
  "commerce_setting.payment_term_days.label": "Default payment terms (days from issue)",
  "commerce_setting.report_source.label": "Where the tax report reads its figures from",
  "commerce_setting.report_source.option.documents": "Fiscal documents",
  "commerce_setting.report_source.option.orders": "Orders",
  "commerce_setting.reserve_enabled.label":
    "(Deprecated — see Sale Rules) Enable Reserve-the-Piece holds",
  "commerce_setting.reserve_ttl_hours.label":
    "(Deprecated — see Sale Rules) Reservation hold duration (hours)",
  "commerce_setting.shipping_vat_inclusive.label":
    "(Deprecated — see Sale Rules) Treat shipping as VAT-inclusive",
  "commerce_setting.vat_id_provider.label": "Registry that confirms VAT numbers",
  "commerce_setting.vat_id_provider.option.none": "None (an admin confirms by hand)",
  "commerce_setting.vat_id_provider.option.vies": "VIES (European Commission)",
  "commerce_setting.waitlist_claim_window_hours.label":
    "Hours a notified waiter may claim the piece (1 or more)",
  "commerce_setting.warranty_months.label": "Warranty length in months",
  "commerce_setting.order_number_format.search_words": "order number, invoice",
  "commerce_setting.warranty_months.search_words": "guarantee",
  "commerce_setting.checkout_guest_contact.search_words": "guest, without account",
};
