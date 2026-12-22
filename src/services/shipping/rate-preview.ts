import type { MoneyCurrency } from "../../lib/money/money.js";
import { DEFAULT_PRODUCT_KIND } from "../catalog/product-kind.js";
import { getRule } from "./rules/registry.js";
import type { ShippingLine, ShippingQuoteContext, ShippingRule } from "./rules/types.js";

/**
 * What a method's rate rules do to the fee, one rule at a time, for a sample parcel (F-496).
 *
 * Rate rules compose in the order they are authored, each receiving the running fee of the ones
 * before it. Most of them (`flat`, tiers, per item, per kilogram, percent, volumetric, a carrier's
 * quote) ignore it and SET the fee, so a list whose order is wrong silently erases the rules above
 * it. The editor shows the fee after each rule, and `replacesRunningFee` flags a rate rule that
 * follows another and does not build on it. It is a flag and not a refusal: stored lists stay valid
 * and "the last rate wins" is sometimes what an operator means.
 *
 * The parcel is a fixed sample (one 1 kg piece worth 100.00 in the currency's own units), and the
 * answer says so in `sample`, so a figure is read as an illustration of the order and not a quote.
 */
export interface RulePreview {
  index: number;
  type: string;
  kind: "gate" | "rate" | "unknown";
  /** The running fee after this rule, in minor units; null for a gate, or a rule that cannot price the sample. */
  feeAfterMinor: number | null;
  /** True for a rate rule that follows another rate rule and ignores the fee it left. */
  replacesRunningFee: boolean;
}

export interface RatePreview {
  sample: { weightGrams: number; subtotalMinor: number; quantity: number };
  rules: RulePreview[];
}

const SAMPLE_WEIGHT_GRAMS = 1000;

export function previewRules(rules: readonly ShippingRule[], currency: MoneyCurrency): RatePreview {
  const subtotalMinor = 100 * 10 ** currency.minorUnit;
  const line: ShippingLine = {
    productId: "sample",
    quantity: 1,
    unitPriceMinor: subtotalMinor,
    weightGrams: SAMPLE_WEIGHT_GRAMS,
    lengthMm: 0,
    widthMm: 0,
    heightMm: 0,
    fragile: false,
    collectionIds: [],
    kind: DEFAULT_PRODUCT_KIND,
  };
  const ctx: ShippingQuoteContext = {
    currency,
    destination: { countryCode: "", regionCode: null, postcode: null },
    lines: [line],
    subtotalMinor,
    customerGroupKey: null,
    // A rule in another currency cannot be priced without the rate registry: shown as unpriced.
    convert: (_amount, from) => ({ unconvertible: true, from }),
  };

  let running = 0;
  let seenRate = false;
  const out: RulePreview[] = [];
  rules.forEach((rule, index) => {
    const handler = getRule(rule.type);
    if (!handler?.rate) {
      out.push({
        index,
        type: rule.type,
        kind: handler ? "gate" : "unknown",
        feeAfterMinor: null,
        replacesRunningFee: false,
      });
      return;
    }
    const result = handler.rate(rule.config, ctx, running);
    const priced = !result.unavailable;
    if (priced) running = Math.max(0, Math.round(result.amountMinor));
    out.push({
      index,
      type: rule.type,
      kind: "rate",
      feeAfterMinor: priced ? running : null,
      replacesRunningFee: seenRate && handler.buildsOnRunningFee !== true,
    });
    seenRate = true;
  });
  return {
    sample: { weightGrams: SAMPLE_WEIGHT_GRAMS, subtotalMinor, quantity: 1 },
    rules: out,
  };
}
