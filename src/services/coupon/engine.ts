import { getRule } from "./registry.js";
import type { CouponContext, CouponEvaluation, CouponRule, EvalContext } from "./types.js";

function ineligible(
  reasonKey: string,
  reasonParams?: Record<string, string | number>,
  reason?: string,
): CouponEvaluation {
  return {
    eligible: false,
    reason,
    reasonKey,
    reasonParams,
    discountCents: 0,
    freeShipping: false,
    giftProductIds: [],
  };
}

/**
 * The coupon engine — pure and synchronous over the injected context.
 *
 *  1. Build the SCOPE-filtered eligible line set.
 *  2. Run every GATE; the first failure makes the coupon ineligible (with a
 *     human reason).
 *  3. Run every EFFECT: sum the discounts, apply the smallest CAP, and clamp to
 *     `[0, eligibleSubtotal]`. (Effect handlers arrive in T5.5; with none
 *     registered the discount is simply 0.)
 *
 * One coupon per cart in M5, so this evaluates a single coupon.
 */
export function evaluateCoupon(
  coupon: { isActive: boolean; rules: CouponRule[] },
  ctx: CouponContext,
): CouponEvaluation {
  if (!coupon.isActive) return ineligible("coupon.not_active");

  let eligibleLines = ctx.lines;
  for (const rule of coupon.rules) {
    const handler = getRule(rule.type);
    if (handler?.scope) eligibleLines = handler.scope(rule.config, eligibleLines);
  }
  const eligibleSubtotalCents = eligibleLines.reduce((sum, l) => sum + l.unitPriceCents, 0);
  const evalCtx: EvalContext = { ...ctx, eligibleLines, eligibleSubtotalCents };

  for (const rule of coupon.rules) {
    const handler = getRule(rule.type);
    if (!handler) return ineligible("coupon.unknown_rule", { type: rule.type });
    if (handler.kind === "gate" && handler.evaluate) {
      const result = handler.evaluate(rule.config, evalCtx);
      if (!result.ok) {
        return ineligible(
          result.reasonKey ?? "coupon.ineligible_generic",
          result.reasonParams,
          result.reason,
        );
      }
    }
  }

  let discountSum = 0;
  let cap = Number.POSITIVE_INFINITY;
  let freeShipping = false;
  const giftProductIds: string[] = [];
  for (const rule of coupon.rules) {
    const handler = getRule(rule.type);
    if (handler?.kind === "effect" && handler.apply) {
      const res = handler.apply(rule.config, evalCtx);
      if (res.discountCents) discountSum += res.discountCents;
      if (res.capCents != null) cap = Math.min(cap, res.capCents);
      if (res.freeShipping) freeShipping = true;
      if (res.giftProductId) giftProductIds.push(res.giftProductId);
    }
  }
  const discountCents = Math.max(0, Math.min(Math.round(discountSum), cap, eligibleSubtotalCents));

  return { eligible: true, discountCents, freeShipping, giftProductIds };
}
