/**
 * English catalog — memberships, entitlements and gated content (M48).
 *
 * One domain file for the whole milestone rather than one per task, which is
 * what the parallel-milestone protocol asks for: two sessions each adding a
 * whole file cannot conflict, and two sessions editing one shared file always
 * can. The key PREFIXES still follow the noun (`membership.`), so the file is
 * the milestone's and the keys are the domain's.
 *
 * ## Two rules the wording follows
 *
 * A refusal names the RULE that was broken, never "invalid". An operator told
 * that a quota plan may not carry a term can fix it; an operator told "invalid"
 * opens a ticket.
 *
 * A gate's refusal says as little as possible. A member-only entry that does
 * not exist and one the reader may not see must be indistinguishable
 * (T48.2b AC7), so there is deliberately no "you need a membership for this"
 * message on a content read — the 404 catalogue's own key is used instead.
 */
export const enMembership: Readonly<Record<string, string>> = {
  // --- plans and categories (T48.1a) ----------------------------------------
  "membership.key_malformed":
    "A key may contain lowercase letters, digits, hyphens and underscores, and must be between 2 and 64 characters.",
  "membership.name_required": "Enter a name.",
  "membership.volume_type_required":
    "Choose whether this plan runs for a term, an allowance, or both.",

  // The volume model. Each of these names the specific disagreement between the
  // mode and the columns, because "invalid plan" leaves an operator comparing
  // five fields by eye.
  "membership.term_required": "A plan that runs for a term needs both a unit and a count.",
  "membership.term_not_allowed":
    "This plan is bounded by its allowance, not by time, so it cannot carry a term. Change it to “both” if it should have one.",
  "membership.quota_required": "A plan bounded by an allowance needs an amount.",
  "membership.quota_unit_required":
    "Say what the allowance is counted in — downloads, articles, hours. An amount with no unit cannot be read back later.",
  "membership.quota_not_allowed":
    "This plan is bounded by time, not by an allowance, so it cannot carry one. Change it to “both” if it should.",
  "membership.term_count_positive": "A term must be at least one unit long.",
  "membership.term_count_integer": "A term is a whole number of units.",
  "membership.quota_amount_positive": "An allowance must be greater than zero.",
  "membership.quota_amount_integer": "An allowance is a whole number of units.",

  "membership.entitlement_unknown":
    "These entitlements are not recognised: {keys}. A plan can only confer something a read path actually checks.",

  "membership.category_key_exists": "A plan category with that key already exists.",
  "membership.category_not_found": "That plan category does not exist.",
  "membership.category_in_use":
    "That category still has plans in it. Move or remove them first — the one-membership-per-category rule is checked against it.",
  "membership.plan_key_exists": "A plan with that key already exists.",
  "membership.plan_not_found": "That plan does not exist.",
  "membership.plan_in_use":
    "Somebody holds this plan, so it cannot be deleted. Deactivate it instead — their subscription has to keep saying what was bought.",
  "membership.product_not_found": "That product does not exist.",
  "membership.product_not_a_service":
    "A membership is priced by a service product. A physical one would take a stock reservation and ask for a shipping method at checkout.",
  "membership.customer_group_not_found": "That customer group does not exist.",

  // --- purchase through the order pipeline (T48.1c) -------------------------
  "membership.account_required":
    "Sign in or create an account to buy a membership. A membership belongs to an account, so there is nobody to give it to on a guest order.",

  // --- subscriptions (T48.1b) -----------------------------------------------
  "membership.subscription_not_found": "That membership does not exist.",
  "membership.subscription_moved":
    "This membership changed while you were working on it. Reload and try again.",
  "membership.plan_inactive": "That plan is no longer offered.",
  "membership.plan_not_on_sale":
    "A membership in your basket is no longer on sale. Remove it to continue.",
  "membership.quantity_must_be_one": "A membership is bought one at a time.",
  // Trials (T63.4).
  "membership.grant_reason_required":
    "Say why you are granting this membership. The reason is shown to the customer and kept on the record.",
  // Names the CATEGORY rather than the plan: the rule is one membership per
  // family, so a customer told "you already have Gold" when they are trying to
  // buy Platinum would be told the wrong thing.
  "membership.already_active_in_category":
    "You already have an active membership in this category. Change or cancel it before taking another.",

  // --- the stored mandate (T48.4a) ------------------------------------------
  "membership.mandate_unsupported":
    "The {provider} payment method cannot store a card for automatic renewal. Choose another payment method, or renew this membership yourself each period.",
  "membership.mandate_not_found": "That stored card does not exist.",
  "membership.not_active": "This membership is not active.",
  "membership.mandate_not_chargeable":
    "That stored card can no longer be charged. Add a new one to keep the membership renewing.",
  // #891 — the browser said the card was stored and the gateway says otherwise.
  // Deliberately not "try again": the customer has just typed a card number,
  // and telling them to repeat it without saying it did not arrive is worse.
  "membership.mandate_setup_incomplete":
    "We could not store that card: the payment provider has no record of it. Nothing was charged. Please enter the card again.",

  // --- the usage ledger (T48.3a) --------------------------------------------
  "membership.quota_consume_positive":
    "An allowance is used in whole units, and the amount must be greater than zero.",
  "membership.quota_reason_required":
    "Say what this was used for. A movement nobody can account for cannot be resolved later.",
  "membership.quota_not_metered":
    "That membership has no allowance to draw on — it is bounded by time.",
  "membership.quota_exhausted": "Only {remaining} left, and {requested} was asked for.",

  // --- operator grant and revoke (T48.1d) -----------------------------------
  "membership.grant_user_deleted":
    "That customer's account was deleted, so it cannot be given a membership.",
  "membership.grant_ends_in_past": "The end of the membership must be in the future.",
  "membership.revoke_reason_required":
    "Say why you are revoking this membership. The reason is kept on the record and shown to the customer.",

  // --- the customer's own control (T48.4c) ----------------------------------
  "membership.auto_renew_needs_card": "Add a card before turning automatic renewal on.",
};
