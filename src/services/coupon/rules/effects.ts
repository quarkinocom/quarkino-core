import { defineCouponRule } from "./define.js";
import { readInt, readString } from "./config.js";
import { notWhole } from "./spec.js";
import type { CouponRuleHandler, EffectResult } from "../types.js";

/**
 * Effect rules contribute a discount (or a benefit). The engine sums every
 * effect's `discountCents`, applies the smallest `capCents`, and clamps the
 * total to `[0, eligibleSubtotal]`. Percentage-style effects work over the
 * SCOPE-filtered eligible subtotal; `FIXED` is a flat amount.
 */

const pct = (cents: number, percent: number) => Math.round((cents * percent) / 100);

/** The effects this file defines, each held to its kind as it is listed (M72 T72.4). */
const handlers: CouponRuleHandler[] = [];
function couponRule(handler: CouponRuleHandler): void {
  handlers.push(defineCouponRule(handler));
}

couponRule({
  type: "PERCENTAGE",
  kind: "effect",
  config: { percent: { kind: "int", required: true, min: 0, max: 100, unit: "percent" } },
  apply: (config, ctx): EffectResult => ({
    discountCents: pct(ctx.eligibleSubtotalCents, readInt(config, "percent") ?? 0),
  }),
});

couponRule({
  type: "FIXED",
  kind: "effect",
  config: { cents: { kind: "int", required: true, min: 0, unit: "minor" } },
  apply: (config): EffectResult => ({ discountCents: readInt(config, "cents") ?? 0 }),
});

couponRule({
  type: "CAP",
  kind: "effect",
  config: { maxCents: { kind: "int", required: true, min: 0, unit: "minor" } },
  apply: (config): EffectResult => ({ capCents: readInt(config, "maxCents") ?? 0 }),
});

couponRule({
  type: "FREE_SHIPPING",
  kind: "effect",
  config: {},
  apply: (): EffectResult => ({ freeShipping: true }),
});

interface Tier {
  minCents: number;
  percent?: number;
  cents?: number;
}

function readTiers(config: Record<string, unknown>): Tier[] {
  const raw = config.tiers;
  if (!Array.isArray(raw)) return [];
  const tiers: Tier[] = [];
  for (const t of raw) {
    if (!t || typeof t !== "object") continue;
    const obj = t as Record<string, unknown>;
    const minCents = readInt(obj, "minCents");
    if (minCents == null) continue;
    const percent = readInt(obj, "percent");
    const cents = readInt(obj, "cents");
    tiers.push({
      minCents,
      ...(percent != null ? { percent } : {}),
      ...(cents != null ? { cents } : {}),
    });
  }
  return tiers.sort((a, b) => a.minCents - b.minCents);
}

couponRule({
  type: "TIERED",
  kind: "effect",
  config: {
    tiers: {
      kind: "objectArray",
      required: true,
      // The row's own keys, for a form: the checks stay in `validate` below.
      items: {
        minCents: { kind: "int", required: true, min: 0, unit: "minor" },
        percent: { kind: "int", min: 0, max: 100, unit: "percent" },
        cents: { kind: "int", min: 0, unit: "minor" },
      },
      itemsAtLeastOneOf: ["percent", "cents"],
    },
  },
  /*
   * The tier objects are checked here rather than by the declaration, because
   * the declaration describes the config's OWN keys and a tier is a row inside
   * one of them.
   *
   * 🔴 `readTiers` SKIPS a tier it cannot read — `continue` on a missing
   * `minCents`, and `percent`/`cents` simply absent when wrong-typed. So
   * `{ tiers: [{ minCents: 5000, percent: "20" }] }` used to pass validation,
   * store, and then discount nothing at all: a tier that matches and pays out
   * zero. The percent bound is AC5, and it is the same bound `PERCENTAGE`
   * has always had.
   */
  validate: (c) => {
    const rows = Array.isArray(c.tiers) ? (c.tiers as Record<string, unknown>[]) : [];
    for (const [index, row] of rows.entries()) {
      const at = `tiers[${index}]`;
      const minCents = row.minCents;
      if (typeof minCents !== "number" || !Number.isInteger(minCents) || minCents < 0) {
        return notWhole(`${at}.minCents`, 0);
      }
      const percent = row.percent;
      const cents = row.cents;
      if (percent === undefined && cents === undefined) {
        return {
          key: "coupon.rule_tier_empty",
          params: { field: at },
          field: at,
          message: `${at} must name a percent or a cents amount.`,
        };
      }
      if (percent !== undefined) {
        if (
          typeof percent !== "number" ||
          !Number.isInteger(percent) ||
          percent < 0 ||
          percent > 100
        ) {
          return notWhole(`${at}.percent`, 0, 100);
        }
      }
      if (cents !== undefined) {
        if (typeof cents !== "number" || !Number.isInteger(cents) || cents < 0) {
          return notWhole(`${at}.cents`, 0);
        }
      }
      for (const key of Object.keys(row)) {
        if (!["minCents", "percent", "cents"].includes(key)) {
          return {
            key: "coupon.rule_setting_unknown",
            params: { field: key, known: "minCents, percent, cents" },
            field: `${at}.${key}`,
            message: `${at}: unknown key "${key}". A tier takes: minCents, percent, cents.`,
          };
        }
      }
    }
    return null;
  },
  apply: (config, ctx): EffectResult => {
    // Spend-more-save-more: the highest tier the FULL cart subtotal reaches.
    const tier = readTiers(config)
      .filter((t) => ctx.subtotalCents >= t.minCents)
      .pop();
    if (!tier) return {};
    if (tier.percent != null)
      return { discountCents: pct(ctx.eligibleSubtotalCents, tier.percent) };
    if (tier.cents != null) return { discountCents: tier.cents };
    return {};
  },
});

couponRule({
  type: "BUY_X_GET_Y",
  kind: "effect",
  config: {
    buy: { kind: "int", required: true, min: 1, unit: "count" },
    get: { kind: "int", required: true, min: 1, unit: "count" },
    discountPercent: { kind: "int", required: true, min: 0, max: 100, unit: "percent" },
  },
  apply: (config, ctx): EffectResult => {
    const buy = readInt(config, "buy") ?? 0;
    const get = readInt(config, "get") ?? 0;
    const discountPercent = readInt(config, "discountPercent") ?? 0;
    const group = buy + get;
    if (group <= 0 || get <= 0) return {};

    // Discount the cheapest `get` pieces in each complete group. Pieces and not
    // lines (F-138): a line carries its whole price and how many it is.
    const lines = [...ctx.eligibleLines].sort(
      (a, b) => a.unitPriceCents / a.quantity - b.unitPriceCents / b.quantity,
    );
    const pieces = lines.reduce((sum, line) => sum + line.quantity, 0);
    let left = Math.floor(pieces / group) * get;
    let discountCents = 0;
    for (const line of lines) {
      const taken = Math.min(left, line.quantity);
      discountCents += pct((line.unitPriceCents * taken) / line.quantity, discountPercent);
      left -= taken;
    }
    return { discountCents };
  },
});

couponRule({
  type: "GIFT_WITH_PURCHASE",
  kind: "effect",
  config: {
    giftProductId: { kind: "string", required: true, refersTo: "product" },
    minCents: { kind: "int", min: 0, unit: "minor" },
  },
  // Kept for the rules already stored: a new one is refused below.
  legacy: true,
  // Nothing turns the gift into a line of the basket or of the order, so a shop
  // that promised one sent none (F-137). Refused where a rule is written; a rule
  // stored before this keeps answering as it did, and shows in the preview.
  validate: () => ({
    key: "coupon.rule_gift_not_added",
    message:
      "a gift is not added to the order by itself; use BUY_X_GET_Y at 100% off for a free item.",
  }),
  apply: (config, ctx): EffectResult => {
    const giftProductId = readString(config, "giftProductId");
    const minCents = readInt(config, "minCents") ?? 0;
    if (giftProductId && ctx.subtotalCents >= minCents) return { giftProductId };
    return {};
  },
});

/** The effects the core ships, in the order they are defined: commerce contributes them. */
export const couponEffects: readonly CouponRuleHandler[] = handlers;
