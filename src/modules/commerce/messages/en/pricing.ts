/**
 * English catalog — tax, prices, customer groups, price lists and campaigns
 * (M29).
 *
 * Moved from the kernel's `money.ts` (M72 T72.6), which keeps the `money.`
 * keys its money library raises: a namespace has one owner. The `currency.`
 * keys went back to it in M76 T76.2, with the currencies (IDEA-76.4).
 */
export const enPricing: Readonly<Record<string, string>> = {
  "tax.class_not_found": "Tax class “{key}” was not found.",
  "tax.no_default_class": "No default tax class is configured.",
  "tax.class_exists": "Tax class “{key}” already exists.",
  "tax.zones_are_the_instances":
    "The tax zones belong to the instance. Act in its main organisation to delete one.",
  "tax.default_zone_changed":
    "Another zone was made the default at the same moment. Check the zones and try again.",
  "tax.default_zone_required": "A default tax zone is required — promote another one first.",
  "tax.default_class_required": "A default tax class is required — promote another one first.",
  "tax.zone_not_found": "Tax zone “{key}” was not found.",
  "tax.class_filter_unknown": "There is no tax class “{key}” to filter by.",
  "tax.zone_filter_unknown": "There is no tax zone “{key}” to filter by.",
  "tax.zone_exists": "Tax zone “{key}” already exists.",
  "tax.rates_are_the_instances":
    "Tax rates belong to the whole instance. Act for the root organisation to delete one.",
  "tax.class_is_untaxed": "This tax class is zero-rated or exempt, so its rates must be 0%.",
  "tax.class_still_charges":
    "{count} active rate(s) of this class still charge tax. End them, or set them to 0%, first.",
  "tax.rate_not_found": "That tax rate was not found.",
  "tax.rate_overlap":
    "Another active rate ({name}) already covers part of this period — one moment must have exactly one rate.",
  "tax.class_in_use":
    "Tax class “{key}” is still in use: {blockers}. Give those another class first.",
  "tax.class_use.rates": "{count} tax rate(s)",
  "tax.class_use.shippingMethods": "{count} shipping method(s)",
  "tax.class_use.products": "{count} product(s)",
  "tax.class_use.trashedProducts": "{count} product(s) in the trash",
  "tax.class_use.contentTypes": "{count} content type(s)",
  "tax.classes_are_the_instances":
    "The tax classes belong to the instance. Act in its main organisation to delete one.",
  "tax.class_inactive": "That tax class is retired and cannot be chosen for a new product.",
  "tax.still_referenced": "Still referenced by {count} rate(s).",
  "tax.invalid_key": "A key is lower-case letters, digits, dashes or underscores.",
  "tax.invalid_date": "That is not a valid date.",
  "tax.window_inverted": "The end of the period must come after its start.",
  "tax.components_required": "A rate needs at least one component.",
  "tax.component_invalid": "Each component is an object with a key and a percentage.",
  "tax.component_duplicate": "Two components share the same key.",
  "tax.component_percent_range": "A component's percentage must be between 0 and 100.",
  // VAT identification (T29.8)
  "tax.vat_id_empty": "Enter a VAT number.",
  "tax.vat_id_unknown_country": "That VAT number does not start with a known country code.",
  "tax.vat_id_bad_format": "That is not a valid VAT number for its country.",
  "tax.vat_id_bad_checksum": "That VAT number failed its check digit.",
  "tax.vat_id_invalid": "That VAT number is not valid.",
  "tax.exemption_needs_confirm_capability":
    "Setting a tax exemption needs the permission to confirm tax details.",
  "tax.exemption_reference_required": "A tax exemption needs its certificate reference.",
  // Statutory invoice notes (T29.8)
  "tax.note.reverse_charge":
    "VAT reverse charge — the customer accounts for the VAT (Article 196, Council Directive 2006/112/EC).",
  "tax.note.reverse_charge_goods":
    "Intra-Community supply of goods, exempt from VAT (Article 138, Council Directive 2006/112/EC). The customer accounts for the VAT on the acquisition.",
  "tax.note.export":
    "Zero-rated export. Any import duties or taxes at the destination are the recipient's responsibility.",
  "tax.note.export_goods":
    "Export of goods, exempt from VAT (Article 146, Council Directive 2006/112/EC). Any import duties or taxes at the destination are the recipient's responsibility.",
  "tax.note.outside_scope":
    "Outside the scope of EU VAT: the service is supplied where the customer is, outside the European Union (Articles 44, 58 and 59, Council Directive 2006/112/EC).",
  "tax.note.exempt_customer": "Exempt from tax under the customer's exemption certificate.",
  // Authored prices (T29.9)
  "price.not_a_number": "A price must be a number.",
  "price.not_integer": "A price is a whole number of the currency's smallest units.",
  "price.negative": "A price cannot be negative.",
  "price.compare_at_below_price": "The “was” price cannot be lower than the price.",
  "price.invalid_date": "That is not a valid date.",
  "price.window_inverted": "The end of the period must come after its start.",
  "price.not_found": "That price was not found.",
  "price.list_currency_mismatch":
    "That price list holds {list} prices, and this one is in {currency}.",
  // Customer groups & price lists (T29.10)
  "customer_group.not_found": "That customer group was not found.",
  // The default group's name, as an instance is seeded (#221).
  "customer_group.seed.default.name": "Retail",
  "customer_group.exists": "A customer group with that key already exists.",
  "customer_group.default_required":
    "A default customer group is required — promote another one first.",
  "customer_group.in_use":
    "Still used by {members} customer(s), {priceLists} price list(s) and {plans} membership plan(s).",
  "customer_group.default_conflict":
    "Another group was made the default at the same moment. Look at the groups again and retry.",
  "customer_group.invalid_key": "A key is lower-case letters, digits, dashes or underscores.",
  "price_list.has_prices":
    "This price list still holds {prices} price(s), which would be deleted with it. Confirm the deletion to go on.",
  "price_list.not_found": "That price list was not found.",
  "price_list.exists": "A price list with that key already exists.",
  "price_list.window_inverted": "The end of the period must come after its start.",
  "price_list.invalid_date": "That is not a valid date.",
  // Campaigns (T29.11)
  "campaign.not_found": "That campaign was not found.",
  "campaign.exists": "A campaign with that key already exists.",
  "campaign.invalid_key": "A key is lower-case letters, digits, dashes or underscores.",
  "campaign.invalid_date": "That is not a valid date.",
  "campaign.window_inverted": "The end of the sale must come after its start.",
  "campaign.currency_required": "An amount-based sale must say which currency it is in.",
  "campaign.currency_unknown": "That currency does not exist.",
  "campaign.value_negative": "A sale's value cannot be negative.",
  "campaign.percent_too_high": "That is more than the {max}% a single sale may take off.",
  "campaign.targets_required": "This scope needs at least one target.",
};
