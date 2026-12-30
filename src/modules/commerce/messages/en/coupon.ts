/** English catalog — coupons: admin, apply, and engine/gate rejection reasons (M27 T27.8 batch C). */
export const enCoupon: Readonly<Record<string, string>> = {
  // ── admin / apply ────────────────────────────────────────────────────────
  "coupon.not_found": "Coupon not found.",
  "coupon.not_on_order": "This order does not carry the code {code}.",
  "coupon.release_share_unknown":
    "This order carries several codes and does not record what {code} alone was worth, so it cannot be released on its own.",
  "coupon.release_not_a_redemption":
    "This is a draft, so its code was never redeemed \u2014 remove it from the draft instead.",
  "coupon.code_exists": "A coupon with that code already exists.",
  "coupon.rules_governed_by_rulebook":
    "This code's terms come from the published promotion “{name}”, so editing them here would change nothing. Edit the promotion and publish a new version.",
  "coupon.code_invalid": "This code isn't valid.",
  "coupon.not_eligible_cart": "This code isn't eligible for your cart.",
  "coupon.no_longer_available": "This code is no longer available.",
  "coupon.no_longer_eligible": "This code is no longer eligible.",
  // Multi-coupon limits (M29 T29.12)
  "coupon.already_applied": "That code is already on your basket.",
  "coupon.max_per_cart": "You can use up to {max} code(s) on one basket.",
  "coupon.codes_disabled": "Discount codes aren't available.",
  // ── engine ───────────────────────────────────────────────────────────────
  "coupon.not_active": "This code is not active.",
  "coupon.unknown_rule": 'Unknown rule "{type}".',
  "coupon.ineligible_generic": "This code isn't eligible.",
  // ── gate rejection reasons ───────────────────────────────────────────────
  "coupon.min_subtotal": "Spend at least {amount} to use this code.",
  "coupon.min_items": "Add at least {count} item(s) to use this code.",
  "coupon.no_eligible_items": "No eligible items in your cart for this code.",
  "coupon.not_active_yet": "This code isn't active yet.",
  "coupon.expired": "This code has expired.",
  "coupon.usage_limit_reached": "This code has reached its usage limit.",
  "coupon.usage_limit_reached_customer":
    "You've already used this code the maximum number of times.",
  "coupon.signin_to_use": "Sign in to use this code.",
  "coupon.signin_welcome": "Sign in to use this welcome code.",
  "coupon.first_orders_only": "This code is for first orders only.",
  "coupon.not_on_account": "This code isn't available on your account.",
  "coupon.members_only": "This code is for members only.",
  "coupon.already_used": "You've already used this code.",
  "coupon.wrong_currency": "This code isn't valid for your currency.",
  "coupon.wrong_destination": "This code isn't valid for your destination.",
  "coupon.wrong_customer_group": "This code isn't valid for your account type.",
  "coupon.rulebook_not_found": "Coupon rulebook not found.",
  "coupon.rulebook_version_immutable":
    "Version {version} is published and cannot be changed. Publish a new version instead.",
  // What is wrong with one rule, shown at its setting (#222): the English sentences the
  // refusal has always used, for the translators to word.
  "coupon.rules_not_a_list": "The rules must be a list.",
  "coupon.rule_malformed": "Rule {place} has no type. Choose one, or remove the rule.",
  "coupon.rule_type_unknown": "Rule {place}: there is no rule of the type “{type}”.",
  "coupon.rule_at": "Rule {place} (“{type}”): {problem}",
  "coupon.rule_config_malformed":
    "Rule {place} (“{type}”): its settings cannot be read. Remove it and add it again.",
  "coupon.rule_config_invalid": "{reason}",
  "coupon.rule_setting_required": "{field} is required.",
  "coupon.rule_setting_unknown": "This rule has no setting {field}. It takes: {known}.",
  "coupon.rule_takes_no_settings": "This rule takes no settings, and {field} was given.",
  "coupon.rule_setting_one_of": "{field} must be one of: {options}.",
  "coupon.rule_setting_text": "{field} must not be empty.",
  "coupon.rule_setting_text_list": "Choose at least one value for {field}.",
  "coupon.rule_setting_rows": "Add at least one row to {field}.",
  "coupon.rule_setting_whole": "{field} must be a whole number.",
  "coupon.rule_setting_whole_at_least": "{field} must be a whole number of at least {min}.",
  "coupon.rule_setting_whole_between": "{field} must be a whole number between {min} and {max}.",
  "coupon.rule_setting_date": "{field} must be a date and time.",
  "coupon.rule_scope_empty":
    "Choose at least one product, collection or brand to include or to leave out.",
  "coupon.rule_window_inverted": "The end must come after the start.",
  "coupon.rule_limit_empty":
    "Set the uses in all, the uses per customer, or both. With neither, this rule limits nothing.",
  "coupon.rule_currency_empty": "Choose at least one currency.",
  "coupon.rule_group_empty": "Choose at least one customer group, to allow or to leave out.",
  "coupon.rule_country_empty": "Choose at least one country, to allow or to leave out.",
  "coupon.rule_tier_empty": "{field} needs a percentage or an amount off.",
  "coupon.rule_gift_not_added":
    "A gift is not added to the order by itself. For a free item, use “Buy X, get Y” with 100% off.",
  "coupon.rulebook_draft_invalid": "This draft cannot be published: {reason}",
  "coupon.not_in_audience": "This code is for a specific group of customers.",
  "coupon.audience_view_not_found": "That saved view was not found.",
  "coupon.rulebook_audience_invalid": "This audience cannot be published: {reason}",
  "coupon.rulebook_audience_missing":
    "This draft has the audience rule and no audience, so nobody could redeem it. Pick a saved view, or remove the rule.",
  "coupon.bulk_code_exists":
    "Code {code} (number {index} in this batch) already exists. No codes were created.",
  "coupon.bulk_code_duplicated":
    "Code {code} appears twice in this batch \u2014 at number {first} and number {index}.",
  "coupon.rulebook_version_taken":
    "Version {version} was published by somebody else while you were publishing. Reload the " +
    "rulebook and publish again.",
  "coupon.destination_unknown":
    "Tell us where this is going to see whether this code applies. It is limited to certain places.",
  "coupon.rule_type.MIN_TOTAL": "Minimum total",
  "coupon.rule_type.MIN_TOTAL.description":
    "The cart's subtotal must reach the amount, in the order's currency.",
  "coupon.rule_type.MIN_ITEMS": "Minimum items",
  "coupon.rule_type.MIN_ITEMS.description": "The cart must hold at least this many pieces.",
  "coupon.rule_type.SCOPE": "Scope",
  "coupon.rule_type.SCOPE.description":
    "Narrows what the code applies to, by product, collection or brand. Only matching lines are discounted, and the code is refused when none match.",
  "coupon.rule_type.WINDOW": "Time window",
  "coupon.rule_type.WINDOW.description": "The code works only between two instants.",
  "coupon.rule_type.USAGE_LIMIT": "Usage limit",
  "coupon.rule_type.USAGE_LIMIT.description":
    "Caps how many times the code may be used, in all or by one customer.",
  "coupon.rule_type.AUDIENCE": "Audience",
  "coupon.rule_type.AUDIENCE.description":
    "Only buyers in the promotion's audience, the saved view frozen when it was published.",
  "coupon.rule_type.FIRST_ORDER": "First order",
  "coupon.rule_type.FIRST_ORDER.description": "Only a signed-in customer with no earlier order.",
  "coupon.rule_type.NEW_CUSTOMER": "New customer",
  "coupon.rule_type.NEW_CUSTOMER.description": "Only a signed-in customer with no earlier order.",
  "coupon.rule_type.CUSTOMER_ALLOWLIST": "Named customers",
  "coupon.rule_type.CUSTOMER_ALLOWLIST.description": "Only the listed customers, by user id.",
  "coupon.rule_type.VIP_ONLY": "VIP customers",
  "coupon.rule_type.VIP_ONLY.description":
    "Only VIP customers, or those carrying the tag when one is named.",
  "coupon.rule_type.ONE_PER_CUSTOMER": "One per customer",
  "coupon.rule_type.ONE_PER_CUSTOMER.description": "A customer may use the code once.",
  "coupon.rule_type.CURRENCY": "Currency",
  "coupon.rule_type.CURRENCY.description": "Only carts priced in the listed currencies.",
  "coupon.rule_type.CUSTOMER_GROUP": "Customer group",
  "coupon.rule_type.CUSTOMER_GROUP.description":
    "Only customers in the listed groups, or not in the excluded ones.",
  "coupon.rule_type.SHIP_TO_DIVISION": "Ship to places",
  "coupon.rule_type.SHIP_TO_DIVISION.description":
    "Only orders shipped to the listed places or to places inside them.",
  "coupon.rule_type.COUNTRY": "Country",
  "coupon.rule_type.COUNTRY.description":
    "Only orders shipped to the listed countries, or not to the excluded ones.",
  "coupon.rule_type.PERCENTAGE": "Percentage off",
  "coupon.rule_type.PERCENTAGE.description": "Takes a percentage off the eligible lines.",
  "coupon.rule_type.FIXED": "Fixed amount off",
  "coupon.rule_type.FIXED.description":
    "Takes a fixed amount, in the order's currency, off the order.",
  "coupon.rule_type.CAP": "Discount cap",
  "coupon.rule_type.CAP.description":
    "Caps the total discount at an amount in the order's currency.",
  "coupon.rule_type.FREE_SHIPPING": "Free delivery",
  "coupon.rule_type.FREE_SHIPPING.description":
    "Waives the delivery fee. Checkout and the order desk both apply it to the order, so the buyer is not charged for delivery.",
  "coupon.rule_type.TIERED": "Spend more, save more",
  "coupon.rule_type.TIERED.description":
    "The highest tier the cart's subtotal reaches gives its percent or fixed amount.",
  "coupon.rule_type.BUY_X_GET_Y": "Buy X, get Y",
  "coupon.rule_type.BUY_X_GET_Y.description":
    "Discounts the cheapest pieces: in every complete group of buy plus get pieces, the get cheapest ones.",
  "coupon.rule_type.GIFT_WITH_PURCHASE": "Gift with purchase",
  "coupon.rule_type.GIFT_WITH_PURCHASE.description":
    "Kept for codes that already carry it: a gift is not added to the order by itself, so a new one is refused. Use buy-X-get-Y at 100% off for a free item.",
  "coupon.rule_setting.MIN_TOTAL.cents": "Minimum subtotal",
  "coupon.rule_setting.MIN_ITEMS.count": "Minimum pieces",
  "coupon.rule_setting.SCOPE.includeProducts": "Only these products",
  "coupon.rule_setting.SCOPE.includeCollections": "Only these collections",
  "coupon.rule_setting.SCOPE.includeBrands": "Only these brands (entry ids)",
  "coupon.rule_setting.SCOPE.excludeProducts": "Except these products",
  "coupon.rule_setting.SCOPE.excludeCollections": "Except these collections",
  "coupon.rule_setting.SCOPE.excludeBrands": "Except these brands (entry ids)",
  "coupon.rule_setting.WINDOW.startsAt": "Starts at",
  "coupon.rule_setting.WINDOW.endsAt": "Ends at",
  "coupon.rule_setting.USAGE_LIMIT.maxTotal": "Uses in all",
  "coupon.rule_setting.USAGE_LIMIT.maxPerCustomer": "Uses per customer",
  "coupon.rule_setting.USAGE_LIMIT.scope": "Counted across",
  "coupon.rule_option.USAGE_LIMIT.scope.code": "this code alone",
  "coupon.rule_option.USAGE_LIMIT.scope.rulebook": "every code of the promotion",
  "coupon.rule_setting.CUSTOMER_ALLOWLIST.userIds": "Customers",
  "coupon.rule_setting.VIP_ONLY.tag": "Customer tag",
  "coupon.rule_setting.CURRENCY.currency": "Currency",
  "coupon.rule_setting.CURRENCY.in": "Currencies",
  "coupon.rule_setting.CUSTOMER_GROUP.in": "In these groups",
  "coupon.rule_setting.CUSTOMER_GROUP.notIn": "Not in these groups",
  "coupon.rule_setting.SHIP_TO_DIVISION.divisionIds": "Places",
  "coupon.rule_setting.COUNTRY.in": "Shipped to these countries",
  "coupon.rule_setting.COUNTRY.notIn": "Not shipped to these countries",
  "coupon.rule_setting.PERCENTAGE.percent": "Percent off",
  "coupon.rule_setting.FIXED.cents": "Amount off",
  "coupon.rule_setting.CAP.maxCents": "Largest discount",
  "coupon.rule_setting.TIERED.tiers": "Tiers",
  "coupon.rule_setting.TIERED.tiers.minCents": "When the subtotal reaches",
  "coupon.rule_setting.TIERED.tiers.percent": "Percent off",
  "coupon.rule_setting.TIERED.tiers.cents": "Amount off",
  "coupon.rule_setting.BUY_X_GET_Y.buy": "Pieces bought",
  "coupon.rule_setting.BUY_X_GET_Y.get": "Pieces discounted",
  "coupon.rule_setting.BUY_X_GET_Y.discountPercent": "Percent off those pieces",
  "coupon.rule_setting.GIFT_WITH_PURCHASE.giftProductId": "Gift product",
  "coupon.rule_setting.GIFT_WITH_PURCHASE.minCents": "Minimum subtotal",
};
