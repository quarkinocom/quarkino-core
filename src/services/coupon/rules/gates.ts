import { defineCouponRule } from "./define.js";
import { readInt, readString, readStringArray } from "./config.js";
import { countsOf, onePerCustomerVerdict, usageLimitVerdict } from "./caps.js";
import type { CouponLine, CouponRuleHandler, EvalContext, GateResult } from "../types.js";

// The cap vocabulary lives in `caps.ts` — see the 🔴 on `USAGE_LIMIT` below.
// Re-exported here because this module is where a reader looks for a gate's
// vocabulary, and because `usesRulebookScope` is what decides whether the
// campaign-wide counts are taken at all.
export { usesRulebookScope, type UsageScope } from "./caps.js";

/** Shared "needs an account" guard for per-customer gates (guests can't pass). */
function needsCustomer(ctx: EvalContext, reasonKey: string): GateResult | null {
  return ctx.customer ? null : { ok: false, reasonKey };
}

/** The gates this file defines, each held to its kind as it is listed (M72 T72.4). */
const handlers: CouponRuleHandler[] = [];
function couponRule(handler: CouponRuleHandler): void {
  handlers.push(defineCouponRule(handler));
}

// --- gates -----------------------------------------------------------------

couponRule({
  type: "MIN_TOTAL",
  kind: "gate",
  config: { cents: { kind: "int", required: true, min: 0, unit: "minor" } },
  evaluate: (config, ctx) => {
    const cents = readInt(config, "cents") ?? 0;
    return ctx.subtotalCents >= cents
      ? { ok: true }
      : { ok: false, reasonKey: "coupon.min_subtotal", reasonParams: { amountMinor: cents } };
  },
});

couponRule({
  type: "MIN_ITEMS",
  kind: "gate",
  config: { count: { kind: "int", required: true, min: 1, unit: "count" } },
  evaluate: (config, ctx) => {
    const count = readInt(config, "count") ?? 0;
    // Pieces and not lines (F-138): three of one thing are three items.
    return ctx.lines.reduce((sum, line) => sum + line.quantity, 0) >= count
      ? { ok: true }
      : { ok: false, reasonKey: "coupon.min_items", reasonParams: { count } };
  },
});

function scopeMatches(line: CouponLine, config: Record<string, unknown>): boolean {
  const incP = readStringArray(config, "includeProducts");
  const incC = readStringArray(config, "includeCollections");
  const incB = readStringArray(config, "includeBrands");
  const excP = readStringArray(config, "excludeProducts");
  const excC = readStringArray(config, "excludeCollections");
  const excB = readStringArray(config, "excludeBrands");

  const hasInclude = Boolean(incP || incC || incB);
  const included =
    !hasInclude ||
    Boolean(incP?.includes(line.productId)) ||
    Boolean(incB && line.brandId && incB.includes(line.brandId)) ||
    Boolean(incC && line.collectionIds.some((c) => incC.includes(c)));

  const excluded =
    Boolean(excP?.includes(line.productId)) ||
    Boolean(excB && line.brandId && excB.includes(line.brandId)) ||
    Boolean(excC && line.collectionIds.some((c) => excC.includes(c)));

  return included && !excluded;
}

couponRule({
  type: "SCOPE",
  kind: "gate",
  config: {
    // Entry ids, of the content types keyed `product`, `collection` and `brand`:
    // a brand is its entry's id, never its name (a product's `data.brand`
    // holds that id, and the storefront's brand filter compares it too).
    includeProducts: { kind: "stringArray", refersTo: "product" },
    includeCollections: { kind: "stringArray", refersTo: "collection" },
    includeBrands: { kind: "stringArray", refersTo: "brand" },
    excludeProducts: { kind: "stringArray", refersTo: "product" },
    excludeCollections: { kind: "stringArray", refersTo: "collection" },
    excludeBrands: { kind: "stringArray", refersTo: "brand" },
  },
  atLeastOneOf: [
    "includeProducts",
    "includeCollections",
    "includeBrands",
    "excludeProducts",
    "excludeCollections",
    "excludeBrands",
  ],
  // A SCOPE naming nothing restricts nothing — which is 10% off the whole cart
  // wearing the costume of a restriction. Refused at authoring time, because
  // there is no reading of an empty SCOPE that anybody meant.
  validate: (c) =>
    Object.keys(c).length === 0
      ? {
          key: "coupon.rule_scope_empty",
          message: "name at least one include or exclude list.",
        }
      : null,
  scope: (config, lines) => lines.filter((l) => scopeMatches(l, config)),
  evaluate: (_config, ctx) =>
    ctx.eligibleLines.length > 0
      ? { ok: true }
      : { ok: false, reasonKey: "coupon.no_eligible_items" },
});

couponRule({
  type: "WINDOW",
  kind: "gate",
  config: {
    startsAt: { kind: "string", unit: "datetime" },
    endsAt: { kind: "string", unit: "datetime" },
  },
  increasing: [["startsAt", "endsAt"]],
  validate: (c) => {
    for (const key of ["startsAt", "endsAt"]) {
      const raw = readString(c, key);
      if (raw && Number.isNaN(Date.parse(raw))) {
        return {
          key: "coupon.rule_setting_date",
          params: { field: key },
          field: key,
          message: `${key} must be an ISO date.`,
        };
      }
    }
    // 🔴 The same refusal the CAMPAIGN side has made since T29.11
    // (`campaign.window_inverted`). Two promotion mechanisms disagreeing about
    // the same rule is how an operator learns that "the window" means
    // different things depending on which screen they are on — and the coupon
    // side was the one that accepted a window that can never open.
    const startsAt = readString(c, "startsAt");
    const endsAt = readString(c, "endsAt");
    if (startsAt && endsAt && Date.parse(endsAt) <= Date.parse(startsAt)) {
      return {
        key: "coupon.rule_window_inverted",
        field: "endsAt",
        message: "the end of the window must come after its start.",
      };
    }
    return null;
  },
  evaluate: (config, ctx) => {
    const startsAt = readString(config, "startsAt");
    const endsAt = readString(config, "endsAt");
    if (startsAt && ctx.now.getTime() < Date.parse(startsAt)) {
      return { ok: false, reasonKey: "coupon.not_active_yet" };
    }
    if (endsAt && ctx.now.getTime() >= Date.parse(endsAt)) {
      return { ok: false, reasonKey: "coupon.expired" };
    }
    return { ok: true };
  },
});

couponRule({
  type: "USAGE_LIMIT",
  kind: "gate",
  /*
   * 🔴 The issue's opening example. `validate` checked `scope` — the one key
   * that cannot make the rule unlimited — and said nothing about `maxTotal` or
   * `maxPerCustomer`, which are read by `usageLimitVerdict` in `caps.ts` and
   * are the only two keys that cap anything. `{"maxTotal": "5"}` was accepted
   * and the coupon was unlimited.
   */
  config: {
    maxTotal: { kind: "int", min: 1, unit: "count" },
    maxPerCustomer: { kind: "int", min: 1, unit: "count" },
    scope: { kind: "string", values: ["code", "rulebook"] },
  },
  atLeastOneOf: ["maxTotal", "maxPerCustomer"],
  validate: (c) =>
    c.maxTotal === undefined && c.maxPerCustomer === undefined
      ? {
          key: "coupon.rule_limit_empty",
          message:
            "name a maxTotal, a maxPerCustomer, or both — a USAGE_LIMIT with neither caps nothing.",
        }
      : null,
  // 🔴 The arithmetic lives in `caps.ts` because the CLAIM takes the same
  // decision under a row lock (#829). Inlining it here again would be a second
  // answer to one question, and the day the two disagreed the cart would quote
  // a discount the checkout refuses.
  evaluate: (config, ctx) => usageLimitVerdict(config, countsOf(ctx)),
});

/**
 * Does this rule list gate on an audience (M55 T55.4e)?
 *
 * The same shape as {@link usesRulebookScope}, and for the same reason: the
 * service spends a query iff this says so, and the gate refuses iff the service
 * did not. One predicate, so the two cannot come apart.
 */
export function usesAudience(rules: readonly { type: string }[]): boolean {
  return rules.some((rule) => rule.type === "AUDIENCE");
}

/**
 * The promotion is for a segment, and this buyer is either in it or not.
 *
 * The rule carries no config: WHICH segment is frozen on the published version
 * (`audienceQuery`), not on the rule, so that editing a saved view cannot
 * change who an already-published promotion is for. The rule's only job is to
 * say that the version's audience applies.
 */
couponRule({
  type: "AUDIENCE",
  kind: "gate",
  config: {},
  evaluate: (_config, ctx) => {
    // A guest is refused, not an error (AC3): `customer` is `null` by design on
    // the storefront, and an audience is a statement about an account.
    const guest = needsCustomer(ctx, "coupon.signin_to_use");
    if (guest) return guest;
    // `null` is "not resolved", and it refuses. An audience gate that admitted
    // everybody when nobody had checked would be a promotion offered to the
    // whole customer base, working perfectly for every one of them.
    return ctx.inAudience === true
      ? { ok: true }
      : { ok: false, reasonKey: "coupon.not_in_audience" };
  },
});

// FIRST_ORDER and NEW_CUSTOMER are the same gate: a signed-in customer with no
// prior orders. (In M5 `hasPriorOrders` is always false, so any account passes.)
const firstOrderGate = {
  kind: "gate" as const,
  config: {},
  evaluate: (_config: Record<string, unknown>, ctx: EvalContext): GateResult => {
    const guest = needsCustomer(ctx, "coupon.signin_welcome");
    if (guest) return guest;
    return ctx.hasPriorOrders ? { ok: false, reasonKey: "coupon.first_orders_only" } : { ok: true };
  },
};
couponRule({ type: "FIRST_ORDER", ...firstOrderGate });
couponRule({ type: "NEW_CUSTOMER", ...firstOrderGate });

couponRule({
  type: "CUSTOMER_ALLOWLIST",
  kind: "gate",
  config: { userIds: { kind: "stringArray", required: true, refersTo: "user" } },
  evaluate: (config, ctx) => {
    const guest = needsCustomer(ctx, "coupon.signin_to_use");
    if (guest) return guest;
    const userIds = readStringArray(config, "userIds") ?? [];
    return userIds.includes(ctx.customer!.id)
      ? { ok: true }
      : { ok: false, reasonKey: "coupon.not_on_account" };
  },
});

couponRule({
  type: "VIP_ONLY",
  kind: "gate",
  // No tag = the account's own `isVip` flag, which is a real configuration and
  // not an omission — so `tag` is optional rather than required.
  config: { tag: { kind: "string" } },
  evaluate: (config, ctx) => {
    const guest = needsCustomer(ctx, "coupon.members_only");
    if (guest) return guest;
    const tag = readString(config, "tag");
    const ok = tag ? ctx.customer!.tags.includes(tag) : ctx.customer!.isVip;
    return ok ? { ok: true } : { ok: false, reasonKey: "coupon.members_only" };
  },
});

couponRule({
  type: "ONE_PER_CUSTOMER",
  kind: "gate",
  config: {},
  // Delegated for the reason `USAGE_LIMIT` is: the claim decides this again.
  evaluate: (_config, ctx) => onePerCustomerVerdict(countsOf(ctx)),
});

/**
 * CURRENCY — admit only carts priced in a listed currency.
 *
 * The allowed set comes from the rule's own config and nowhere else. It used to
 * fall back to `["EUR"]`, which quietly made every unconfigured CURRENCY rule an
 * "EUR only" rule on a shop that had never heard of the euro (M29 T29.12). A
 * rule that names no currency now constrains nothing — the honest reading of an
 * empty configuration.
 */
couponRule({
  type: "CURRENCY",
  kind: "gate",
  config: {
    currency: { kind: "string", refersTo: "currency" },
    in: { kind: "stringArray", refersTo: "currency" },
  },
  atLeastOneOf: ["currency", "in"],
  // A CURRENCY naming no currency constrains nothing (M29 T29.12 made that the
  // honest reading of an empty config) — and a rule that constrains nothing is
  // not what anybody writes a CURRENCY rule for.
  validate: (c) =>
    c.currency === undefined && c.in === undefined
      ? { key: "coupon.rule_currency_empty", message: "name a currency, or a list in `in`." }
      : null,
  evaluate: (config, ctx) => {
    const single = readString(config, "currency");
    const allowed = readStringArray(config, "in") ?? (single ? [single] : null);
    if (!allowed || allowed.length === 0) return { ok: true };
    return allowed.some((code) => code.toUpperCase() === ctx.currency.toUpperCase())
      ? { ok: true }
      : { ok: false, reasonKey: "coupon.wrong_currency" };
  },
});

/**
 * CUSTOMER_GROUP — admit or deny by the buyer's commercial segment (M29
 * T29.10). Registered like every other gate: the engine core is untouched,
 * which is the whole point of the registry.
 *
 * A guest has no group of their own and is treated as the default segment, so
 * `{ in: ["wholesale"] }` denies them rather than silently admitting.
 */
couponRule({
  type: "CUSTOMER_GROUP",
  kind: "gate",
  config: {
    in: { kind: "stringArray", refersTo: "customer_group" },
    notIn: { kind: "stringArray", refersTo: "customer_group" },
  },
  atLeastOneOf: ["in", "notIn"],
  validate: (c) =>
    c.in === undefined && c.notIn === undefined
      ? { key: "coupon.rule_group_empty", message: "name a group list in `in` or `notIn`." }
      : null,
  evaluate: (config, ctx) => {
    const groupKey = ctx.customer?.groupKey ?? "default";
    const inList = readStringArray(config, "in");
    const notIn = readStringArray(config, "notIn");
    if (inList && !inList.includes(groupKey)) {
      return { ok: false, reasonKey: "coupon.wrong_customer_group" };
    }
    if (notIn && notIn.includes(groupKey)) {
      return { ok: false, reasonKey: "coupon.wrong_customer_group" };
    }
    return { ok: true };
  },
});

/**
 * Does any rule gate on WHERE the order is going, by place (M54 T54.7)?
 *
 * The same shape as {@link usesAudience}, and for the same reason: the service
 * spends its one query iff this says so, and the gate refuses iff the service
 * did not. One predicate, so the two cannot come apart.
 */
export function usesDestinationDivision(rules: readonly { type: string }[]): boolean {
  return rules.some((rule) => rule.type === "SHIP_TO_DIVISION");
}

/**
 * Does any rule gate on WHERE the order is going, by country (#746)?
 *
 * The sibling of {@link usesDestinationDivision}, and it exists for the same
 * reason: the service resolves a destination iff this says so, and the gate
 * refuses iff the service could not. One predicate, so the two cannot come
 * apart — which is exactly how `COUNTRY` came apart in the first place.
 */
export function usesDestinationCountry(rules: readonly { type: string }[]): boolean {
  return rules.some((rule) => rule.type === "COUNTRY");
}

/**
 * "Free shipping to Tehran" — the promotion every shop asks for (M54 T54.7).
 *
 * ## Why this is not `COUNTRY` with a longer list
 *
 * `COUNTRY` compares two-letter codes; the finest thing it can say is "Iran".
 * This names a place in the division tree, and it matches by PREFIX — so
 * naming Tehran province covers every city and neighbourhood inside it, at any
 * depth, in one comparison and with no recursion.
 *
 * ## `null` refuses, and the comment is the load-bearing part
 *
 * `destinationDivisionPath` is `null` when the question could not be answered,
 * and this gate refuses then. That follows `AUDIENCE`'s written rule that an
 * unasked question is not a passed one, and the consequence here is sharper: a
 * destination gate that passed on `null` would honour "free shipping to Tehran"
 * for every address on earth, and it would look right in every test that had an
 * address.
 *
 * It is deliberately NOT `COUNTRY`'s behaviour, which passes on a null country.
 * That gate has done so since M5 and `destinationCountry` has never been
 * populated at a real call site — which is a defect in its own right and is
 * reported rather than copied. Copying its shape here would have made the new
 * gate wrong in the same way on its first day.
 *
 * The config is `{ divisionIds: string[] }` and `validate` refuses a malformed
 * one at AUTHORING time (AC 6): an operator publishing a promotion learns it is
 * broken while writing it, not when a customer's code silently stops applying.
 */
couponRule({
  type: "SHIP_TO_DIVISION",
  kind: "gate",
  config: { divisionIds: { kind: "stringArray", required: true, refersTo: "division" } },
  evaluate: (config, ctx) => {
    const ids = readStringArray(config, "divisionIds") ?? [];
    // Refused, never passed. See the module comment above and the field's own
    // comment in `types.ts` — both say the same thing, because this is the
    // sentence a later reader is most likely to try to "simplify".
    if (!ctx.destinationDivisionPath) {
      return { ok: false, reasonKey: "coupon.destination_unknown" };
    }
    // Segments, not a substring: `/d_tehran_p/` must not satisfy a rule naming
    // `d_tehran`. The same trap `zone-match.ts` documents, one module over.
    const chain = ctx.destinationDivisionPath.split("/").filter(Boolean);
    return ids.some((id) => chain.includes(id))
      ? { ok: true }
      : { ok: false, reasonKey: "coupon.wrong_destination" };
  },
});

couponRule({
  type: "COUNTRY",
  kind: "gate",
  config: {
    in: { kind: "stringArray", refersTo: "country" },
    notIn: { kind: "stringArray", refersTo: "country" },
  },
  atLeastOneOf: ["in", "notIn"],
  validate: (c) =>
    c.in === undefined && c.notIn === undefined
      ? { key: "coupon.rule_country_empty", message: "name a country list in `in` or `notIn`." }
      : null,
  evaluate: (config, ctx) => {
    // 🔴 Refused, never passed (#746).
    //
    // This line read `if (ctx.destinationCountry == null) return { ok: true };`
    // with the comment "unknown in the cart — enforced at checkout (M6)". M6
    // shipped without it. `destinationCountry` was never populated at any real
    // call site, so the gate passed unconditionally and every country-restricted
    // promotion on the instance was claimable from anywhere — for as long as
    // both the code and the comment existed.
    //
    // A deferral written as a comment is a promise, and nothing in a suite
    // checks that a promise was kept. `SHIP_TO_DIVISION` was deliberately built
    // the other way round in M54 T54.7, refusing on null with its own reason,
    // BECAUSE of this defect; it is the template rather than the exception, and
    // the two destination gates now behave the same way.
    //
    // The reason key is distinct on purpose. "We do not know where this is
    // going" and "this promotion is not for where this is going" are different
    // things to tell a customer, and collapsing them makes a fixable state
    // ("add an address") look like a refusal.
    if (ctx.destinationCountry == null) {
      return { ok: false, reasonKey: "coupon.destination_unknown" };
    }
    // Compared upper-cased on both sides: a rule typed `it` met a destination `IT` and refused it (F-488).
    const destination = ctx.destinationCountry.toUpperCase();
    const upper = (list: string[] | null | undefined) =>
      list?.map((code) => code.trim().toUpperCase());
    const inList = upper(readStringArray(config, "in"));
    const notIn = upper(readStringArray(config, "notIn"));
    if (inList && !inList.includes(destination)) {
      return { ok: false, reasonKey: "coupon.wrong_destination" };
    }
    if (notIn && notIn.includes(destination)) {
      return { ok: false, reasonKey: "coupon.wrong_destination" };
    }
    return { ok: true };
  },
});

/** The gates the core ships, in the order they are defined: commerce contributes them. */
export const couponGates: readonly CouponRuleHandler[] = handlers;
