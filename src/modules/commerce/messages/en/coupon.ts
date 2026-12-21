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
    "This code's terms come from its published rulebook, so editing them here would change nothing. Edit rulebook {rulebookId} and publish a new version.",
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
  "coupon.rulebook_draft_invalid": "This draft cannot be published: {reason}",
  "coupon.not_in_audience": "This code is for a specific group of customers.",
  "coupon.audience_view_not_found": "That saved view was not found.",
  "coupon.rulebook_audience_invalid": "This audience cannot be published: {reason}",
  "coupon.rulebook_audience_missing":
    "This draft gates on an audience but names none, so nobody could redeem it. Pick a saved view, or remove the AUDIENCE rule.",
  "coupon.bulk_code_exists":
    "Code {code} (number {index} in this batch) already exists. No codes were created.",
  "coupon.bulk_code_duplicated":
    "Code {code} appears twice in this batch \u2014 at number {first} and number {index}.",
  "coupon.rulebook_version_taken":
    "Version {version} was published by somebody else while you were publishing. Reload the " +
    "rulebook and publish again.",
  "coupon.destination_unknown":
    "Tell us where this is going to see whether this code applies. It is limited to certain places.",
};
