/** English catalog — shipping zones / methods / rates (M27 T27.8 batch C; M29 T29.21). */
export const enShipping: Readonly<Record<string, string>> = {
  "shipping.zone_not_found": "Shipping zone not found.",
  "shipping.method_not_found": "Shipping method not found.",
  "shipping.rate_not_found": "Shipping rate not found.",
  "shipping.rate_exists": "A rate for that method and zone already exists.",
  "shipping.zone_key_exists": "A shipping zone with that key already exists.",
  "shipping.method_key_exists": "A shipping method with that key already exists.",
  "shipping.tax_class_not_found":
    "This tax class does not exist. Leave it empty to use the order's default class.",
  "shipping.form_not_found":
    "This form is not one the instance can use. A shipping method is offered by the whole instance, so it may only ask questions from a form the instance owns — not one belonging to a company. Leave it empty if the method asks no delivery questions.",
  "shipping.media_asset_not_found":
    "This image is not one the instance can use. A shipping method is offered by the whole instance, so it may only show an image the instance owns.",
  "shipping.zone_matches_nothing":
    "A zone needs at least one place to match on — countries, regions, postcode patterns, named places, or the customs union. A zone with none of them can never be offered.",
  "shipping.rate_currency_unknown":
    "This currency is not one the shop trades in. Add it under Currencies first, or price the rate in an existing one.",
  "shipping.rate_currency_unconvertible":
    "There is no exchange rate from this currency to the shop's default, so this rate could not be quoted correctly. Add a rate for the pair, or price this one in the shop's default currency.",
  "shipping.rules_invalid": "One or more shipping rules are invalid.",
  // Shop-level shipping rules (T29.16).
  "shipping.inactive": "This shop is not shipping orders at the moment.",
  "shipping.method_not_allowed": "That shipping method is not available for this shop.",
  // Delivery windows & slots (T29.22).
  "shipping.window_invalid": "The delivery-window settings are invalid.",
  "shipping.slot_invalid": "The delivery-slot settings are invalid.",
  // What is wrong with one field of a rule, a window or a slot (#96, F-636).
  "shipping.rules_not_a_list": "The rules must be a list.",
  "shipping.rule_malformed": "Rule {place} has no type. Choose one, or remove the rule.",
  "shipping.rule_type_unknown": "Rule {place}: there is no rule of the type “{type}”.",
  "shipping.rule_config_malformed":
    "Rule {place} (“{type}”): its settings cannot be read. Remove it and add it again.",
  "shipping.rule_field_required": "Rule {place} (“{type}”): {field} is required.",
  "shipping.rule_one_of_required": "Rule {place} (“{type}”): {first} or {second} is required.",
  "shipping.rule_tiers_required": "Rule {place} (“{type}”): add at least one tier, with its fee.",
  "shipping.rule_positive_integer":
    "Rule {place} (“{type}”): {field} must be a whole number above zero.",
  "shipping.rule_field_unknown": "Rule {place} (“{type}”): it has no setting {field}.",
  "shipping.rule_field_not_whole":
    "Rule {place} (“{type}”): {field} must be a whole number, zero or more.",
  "shipping.rule_config_invalid": "Rule {place} (“{type}”): {reason}",
  "shipping.window_lead_days": "Must be a whole number of days, zero or more.",
  "shipping.window_max_advance_days": "Must be a whole number of days, one or more.",
  "shipping.window_never_opens":
    "No day could ever be chosen: the notice is longer than the {maxAdvanceDays} days booking is open.",
  "shipping.window_weekdays": "Weekdays are numbers from 0 (Sunday) to 6 (Saturday).",
  "shipping.window_holidays": "Each holiday must be a real date, written yyyy-mm-dd.",
  "shipping.window_timezone": "This time zone is not known.",
  "shipping.time_malformed": "Must be a time written HH:MM, on a 24-hour clock.",
  "shipping.slot_ends_before_start": "The end must be after the start.",
  "shipping.slot_weekdays":
    "Must be a list of different days, 1 (Monday) to 7 (Sunday). An empty list means every day.",
  "shipping.slot_capacity": "Must be a whole number, one or more.",
  "shipping.method_booked":
    "Orders are booked on this method’s slots. Switch the method off instead.",
  "shipping.slot_booked": "Orders are booked on this slot. Switch it off to stop new bookings.",
  "shipping.slot_not_found": "Delivery slot not found.",
  // Carriers, shipments & tracking (T29.23).
  "shipping.carrier_unavailable": "No carrier is available to ship this method.",
  "shipping.carrier_not_found": "Shipping carrier not found.",
  "shipping.carrier_key_exists": "A shipping carrier with that key already exists.",
  "shipping.carrier_provider_unknown": "That shipping provider is not registered.",
  // Quote reasons — why a method is not offered (T29.21).
  "shipping.unavailable": "This shipping method is not available for your order.",
  "shipping.no_rate": "No rate is configured for this destination.",
  // A fee in a currency with no rate to the order currency (#1087).
  "shipping.rate_not_convertible":
    "This method is priced in {currency}, which can't be converted right now.",
  "shipping.unknown_rule": "This method has an unrecognised rule and cannot be quoted.",
  // A free line the customer cannot explain is a support ticket (T63.5 AC 3).
  "shipping.member_free": "Free delivery, included with your membership.",
  "shipping.gate_destination": "This method does not deliver to your destination.",
  "shipping.gate_weight_min": "Your order is too light for this method.",
  "shipping.gate_weight_max": "Your order is too heavy for this method.",
  "shipping.gate_dimension": "An item is too large for this method.",
  "shipping.gate_value_min": "Your order value is below this method's minimum.",
  "shipping.gate_value_max": "Your order value is above this method's maximum.",
  "shipping.gate_items_min": "Your order has too few items for this method.",
  "shipping.gate_items_max": "Your order has too many items for this method.",
  "shipping.gate_category": "An item's category is not eligible for this method.",
  "shipping.gate_product_kind": "This method does not carry one of your items.",
  "shipping.gate_customer_group": "This method is not available to your account.",
};
