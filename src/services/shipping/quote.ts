import { getRule } from "./rules/registry.js";
import type { ShippingQuote, ShippingQuoteContext, ShippingRule } from "./rules/types.js";

/**
 * `quoteShipping` (M29 T29.21) — pure. Given ONE method's rules and a resolved
 * context, decide whether the method is offered and, if so, what it costs.
 *
 *  1. Every GATE rule must pass; a failing gate makes the method unavailable
 *     with the gate's reason (never €0).
 *  2. RATE rules compose in authored order into a fee. A method with no rate
 *     rule falls back to its per-zone flat rate (`fallbackRate`), which is what
 *     keeps the seeded UK/RoW amounts and the free EU zone working unchanged.
 *  3. A method with neither rate rules NOR a fallback is unavailable, not free
 *     (AC6).
 *  4. An unknown rule TYPE on read (a rule removed by a downgrade) makes the
 *     method unavailable with a logged reason rather than throwing (AC9).
 */

export interface FallbackRate {
  amountMinor: number;
  currency: string;
}

export function quoteShipping(
  rules: ShippingRule[],
  ctx: ShippingQuoteContext,
  fallbackRate: FallbackRate | null,
): ShippingQuote {
  const base: Omit<ShippingQuote, "available" | "amountMinor"> = {
    reasons: [],
    currency: ctx.currency,
    approximate: false,
    rateUsedAt: null,
    appliedRules: [],
  };

  // Split the rules, refusing an unknown type up front (AC9 read path).
  const gates: ShippingRule[] = [];
  const rates: ShippingRule[] = [];
  for (const rule of rules) {
    const handler = getRule(rule.type);
    if (!handler) {
      return {
        ...base,
        available: false,
        amountMinor: 0,
        reasons: [{ key: "shipping.unknown_rule", params: { type: rule.type } }],
      };
    }
    (handler.kind === "gate" ? gates : rates).push(rule);
  }

  // Gates first — any refusal ends it.
  for (const rule of gates) {
    const result = getRule(rule.type)!.evaluate!(rule.config, ctx);
    if (!result.ok) {
      return {
        ...base,
        available: false,
        amountMinor: 0,
        reasons: [
          {
            key: result.reasonKey ?? "shipping.unavailable",
            ...(result.reasonParams ? { params: result.reasonParams } : {}),
          },
        ],
      };
    }
  }

  // Rate — the pipeline, or the per-zone fallback.
  let amountMinor = 0;
  let approximate = false;
  let rateUsedAt: Date | null = null;
  /** Keep the OLDEST observation: a fee is only as current as its stalest input. */
  const observed = (at: Date | undefined): void => {
    if (at && (!rateUsedAt || at < rateUsedAt)) rateUsedAt = at;
  };
  const appliedRules: string[] = [];

  if (rates.length > 0) {
    for (const rule of rates) {
      const result = getRule(rule.type)!.rate!(rule.config, ctx, amountMinor);
      // A rate rule that cannot price the method (a carrier with no live quote)
      // makes it unavailable with a reason, exactly like a failing gate (T29.23).
      if (result.unavailable) {
        return {
          ...base,
          available: false,
          amountMinor: 0,
          reasons: [
            {
              key: result.unavailable.reasonKey,
              ...(result.unavailable.reasonParams
                ? { params: result.unavailable.reasonParams }
                : {}),
            },
          ],
        };
      }
      amountMinor = Math.max(0, Math.round(result.amountMinor));
      if (result.approximate) approximate = true;
      observed(result.rateUsedAt);
      appliedRules.push(rule.type);
    }
  } else if (fallbackRate) {
    if (fallbackRate.currency.toUpperCase() === ctx.currency.code.toUpperCase()) {
      amountMinor = Math.max(0, fallbackRate.amountMinor);
    } else {
      const converted = ctx.convert(fallbackRate.amountMinor, fallbackRate.currency);
      // The zone's flat rate is in a currency with no rate to convert it: not
      // priceable, so not offered (#1087) — AC6's "unavailable, not free", for
      // the figure that would otherwise be charged in the wrong currency.
      if ("unconvertible" in converted) {
        return {
          ...base,
          available: false,
          amountMinor: 0,
          reasons: [{ key: "shipping.rate_not_convertible", params: { currency: converted.from } }],
        };
      }
      amountMinor = Math.max(0, converted.amountMinor);
      approximate = converted.approximate;
      if (converted.approximate) observed(converted.rateUsedAt);
    }
    appliedRules.push("zone_flat");
  } else {
    // Nothing priced this method — unavailable, not free (AC6).
    return {
      ...base,
      available: false,
      amountMinor: 0,
      reasons: [{ key: "shipping.no_rate" }],
    };
  }

  return { ...base, available: true, amountMinor, approximate, rateUsedAt, appliedRules };
}
