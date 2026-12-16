import { readInt, readString } from "./config.js";
import type { CouponRule, EvalContext, GateResult } from "../types.js";

/**
 * The redemption caps, decided in one place because they are decided TWICE
 * (#829, W3.10).
 *
 * A gate decides a cap against counts taken while the customer is looking at
 * the cart. A CLAIM decides it again, under the rulebook's row lock, against
 * counts taken from the ledger microseconds before the row is written. #829 is
 * what happens when only the first of those exists.
 *
 * 🔴 Two decisions must never become two implementations. A claim that
 * re-derived `maxTotal` would be a second answer to one question, and the day
 * the two disagreed the cart would quote a discount the checkout refuses —
 * which is worse than the race, because it is not a race: it happens to
 * everybody, every time.
 *
 * So this module holds the arithmetic and nothing else. It registers no rule,
 * imports no registry, and can be called from inside a transaction without
 * dragging the evaluation engine in behind it.
 */

/**
 * What a `USAGE_LIMIT` counts (M55 T55.4d, D55.4d-1).
 *
 * **`"code"` is the default, and that is a compatibility decision rather than a
 * preference.** Every coupon authored before rulebooks existed carries a
 * `USAGE_LIMIT` with no scope, and reading those as campaign-wide would change
 * what every shipped promotion means — silently, and in the direction that
 * gives customers fewer redemptions than the operator sold.
 *
 * **`"rulebook"` is what a rulebook is FOR.** Fifty influencer codes with one
 * cap of five hundred is a different product from fifty codes with ten each,
 * and before this there was no way to say the first. Which one a promotion is
 * therefore belongs in the promotion's own config, not in a global setting that
 * would make every existing campaign change meaning when somebody flipped it.
 */
export type UsageScope = "code" | "rulebook";

function readScope(config: Record<string, unknown>): UsageScope {
  return readString(config, "scope") === "rulebook" ? "rulebook" : "code";
}

/**
 * Does this rule list need the campaign-wide counts taken?
 *
 * The ONE predicate, exported, used by the caller that decides whether to spend
 * the two queries AND by the tests that assert the wiring. Written twice — once
 * here and once as a condition in `buildContext` — it would be two answers to
 * one question, and the day they disagreed a campaign-wide cap would read a
 * count nobody took.
 */
export function usesRulebookScope(rules: readonly { type: string; config?: unknown }[]): boolean {
  return rules.some(
    (rule) =>
      rule.type === "USAGE_LIMIT" &&
      readScope((rule.config ?? {}) as Record<string, unknown>) === "rulebook",
  );
}

/**
 * The four numbers a cap is decided from, and nothing else.
 *
 * `null` for either rulebook count means NOT COUNTED, never "none". Letting an
 * uncounted campaign cap through is how a promotion with a five-hundred limit
 * becomes unlimited, and the failure would be invisible: every code would
 * simply keep working.
 */
export interface RedemptionCounts {
  global: number;
  customer: number;
  rulebook: number | null;
  rulebookCustomer: number | null;
  /** Whether there is an account behind this at all — a guest fails every per-customer cap. */
  hasCustomer: boolean;
}

/** One `USAGE_LIMIT` rule's verdict, given the counts. */
export function usageLimitVerdict(
  config: Record<string, unknown>,
  counts: RedemptionCounts,
): GateResult {
  const maxTotal = readInt(config, "maxTotal");
  const maxPerCustomer = readInt(config, "maxPerCustomer");
  const scope = readScope(config);
  const total = scope === "rulebook" ? counts.rulebook : counts.global;
  const mine = scope === "rulebook" ? counts.rulebookCustomer : counts.customer;

  if (maxTotal != null && (total === null || total >= maxTotal)) {
    return { ok: false, reasonKey: "coupon.usage_limit_reached" };
  }
  if (maxPerCustomer != null) {
    if (!counts.hasCustomer) return { ok: false, reasonKey: "coupon.signin_to_use" };
    if (mine === null || mine >= maxPerCustomer) {
      return { ok: false, reasonKey: "coupon.usage_limit_reached_customer" };
    }
  }
  return { ok: true };
}

/** `ONE_PER_CUSTOMER`'s verdict, given the counts. */
export function onePerCustomerVerdict(counts: RedemptionCounts): GateResult {
  if (!counts.hasCustomer) return { ok: false, reasonKey: "coupon.signin_to_use" };
  return counts.customer === 0 ? { ok: true } : { ok: false, reasonKey: "coupon.already_used" };
}

/**
 * Which rule types are decided by a COUNT.
 *
 * Stated once, here, and pinned by `test/endpoint/_meta/redemption-caps.test.ts`:
 * a rule whose `evaluate` reads one of the four count fields and is not in this
 * list would be enforced at the cart and unenforced at the claim — which is
 * #829 again, for one rule, and silently.
 */
export const COUNTING_RULE_TYPES = ["USAGE_LIMIT", "ONE_PER_CUSTOMER"] as const;

/**
 * Every counting cap on one rule list, decided together — what a CLAIM calls.
 *
 * The engine takes the same decision one rule at a time, through the two
 * verdict functions above; this is the same decision taken over the whole list
 * by the code that is about to write the row.
 */
export function redemptionCapVerdict(
  rules: readonly CouponRule[],
  counts: RedemptionCounts,
): GateResult {
  for (const rule of rules) {
    const config = rule.config ?? {};
    const verdict =
      rule.type === "USAGE_LIMIT"
        ? usageLimitVerdict(config, counts)
        : rule.type === "ONE_PER_CUSTOMER"
          ? onePerCustomerVerdict(counts)
          : null;
    if (verdict && !verdict.ok) return verdict;
  }
  return { ok: true };
}

/** An evaluation context's counts, in the shape the cap arithmetic takes. */
export function countsOf(ctx: EvalContext): RedemptionCounts {
  return {
    global: ctx.couponGlobalRedemptions,
    customer: ctx.couponCustomerRedemptions,
    rulebook: ctx.rulebookRedemptions,
    rulebookCustomer: ctx.rulebookCustomerRedemptions,
    hasCustomer: Boolean(ctx.customer),
  };
}
