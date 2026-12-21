import { describe, expect, it } from "vitest";
import { quoteShipping } from "../../src/services/shipping/quote.js";
import { validateShippingRules } from "../../src/services/shipping/rules/registry.js";
import { shippingRates } from "../../src/services/shipping/rules/rates.js";
import { readShippingDims } from "../../src/services/shipping/shipping-line.js";
import type {
  ShippingLine,
  ShippingQuoteContext,
} from "../../src/services/shipping/rules/types.js";

/**
 * A big light box, and a thing that must not be dropped (M67 T67.5, #251).
 *
 * ## #251's premise was half wrong, and the correction splits it in two
 *
 * The issue says the fragile flag and the dimensions "feed shipping rate
 * selection, which today ignores them". **Dimensions were never ignored** —
 * `readShippingDims` has always put weight, length, width and height into the
 * rate context. What was missing is a rule that CONSUMES them, and the one that
 * matters is dimensional weight: carriers bill `L×W×H ÷ divisor` when it
 * exceeds actual weight, so an engine that bills only on mass under-charges
 * systematically on bulky goods — silently, because every quote looks fine.
 *
 * `fragile` was a different problem entirely: it lived on `ProductUnit` and the
 * context is built from the ENTRY's `shipping` field group, so it was not
 * merely unused, it was **unreachable**.
 */

const EUR = {
  code: "EUR",
  minorUnit: 2,
  symbol: "€",
  symbolPosition: "BEFORE" as const,
  roundingMode: "HALF_UP" as const,
  decimalSeparator: null,
  thousandSeparator: null,
};

const line = (over: Partial<ShippingLine> = {}): ShippingLine => ({
  productId: "p",
  quantity: 1,
  unitPriceMinor: 10_000,
  weightGrams: 0,
  lengthMm: 0,
  widthMm: 0,
  heightMm: 0,
  fragile: false,
  collectionIds: [],
  kind: "PHYSICAL",
  ...over,
});

const ctx = (lines: ShippingLine[]): ShippingQuoteContext => ({
  currency: EUR,
  destination: { countryCode: "IT", regionCode: null, postcode: null },
  lines,
  subtotalMinor: lines.reduce((s, l) => s + l.unitPriceMinor * l.quantity, 0),
  customerGroupKey: null,
  convert: (amountMinor: number) => ({
    amountMinor,
    approximate: true,
    rateUsedAt: new Date("2026-09-01T00:00:00.000Z"),
  }),
  carrierQuote: null,
});

const quote = (rules: { type: string; config: Record<string, unknown> }[], lines: ShippingLine[]) =>
  quoteShipping(rules, ctx(lines), null);

describe("the existing rate rules are untouched (AC 1)", () => {
  it("still offers exactly the nine it had, plus the two this task adds", () => {
    // Asserted FIRST and by name: dimensions already reached the context and no
    // existing rule read them, so nothing should change for anybody who has not
    // authored one of the new rules.
    const types = shippingRates.map((rule) => rule.type);
    expect(types.slice(0, 9)).toEqual([
      "flat",
      "tiered_by_price",
      "tiered_by_weight",
      "per_item",
      "per_kg",
      "free_over_threshold",
      "handling_fee",
      "percent_of_subtotal",
      "provider_quote",
    ]);
    // M67 T67.5 (#251) — the two that make dimensions and fragility reachable.
    // Before them, `readShippingDims` put four numbers into the context that no
    // rule consumed, which is the gap #251 half-described.
    expect(types.slice(9)).toEqual(["volumetric_weight", "fragile_surcharge"]);
  });

  it("prices a per_kg basket exactly as it did before dimensions were consumable", () => {
    // A 1.2kg parcel in a large box. `per_kg` must not have learned about the
    // box: it rounds mass up to 2kg and charges twice, dimensions or no.
    const bulky = line({ weightGrams: 1_200, lengthMm: 600, widthMm: 400, heightMm: 400 });
    const result = quote([{ type: "per_kg", config: { amountMinor: 500 } }], [bulky]);
    expect(result.amountMinor).toBe(1_000);
  });
});

describe("volumetric weight (AC 2, AC 3, AC 4)", () => {
  /** 60 × 40 × 40 cm = 96,000 cm³; ÷5000 = 19.2 kg volumetric. */
  const bigLightBox = line({ weightGrams: 2_000, lengthMm: 600, widthMm: 400, heightMm: 400 });

  it("bills the VOLUMETRIC weight when it exceeds the actual one", () => {
    const result = quote(
      [{ type: "volumetric_weight", config: { amountMinorPerKg: 100, divisor: 5000 } }],
      [bigLightBox],
    );
    // 19.2 kg → 20 whole kg × €1.00. Actual weight would have charged €2.00,
    // which is the systematic under-charge this rule exists to stop.
    expect(result.amountMinor).toBe(2_000);
  });

  it("🔴 bills the ACTUAL weight when it exceeds the volumetric one (AC 3)", () => {
    // A dense small parcel: 10 × 10 × 10 cm = 1,000 cm³ ÷ 5000 = 0.2 kg
    // volumetric, against 8 kg of actual weight. Taking the minimum — or simply
    // replacing actual with volumetric — ships a heavy parcel for almost
    // nothing, which is the same mistake in the other direction.
    const dense = line({ weightGrams: 8_000, lengthMm: 100, widthMm: 100, heightMm: 100 });
    const result = quote(
      [{ type: "volumetric_weight", config: { amountMinorPerKg: 100, divisor: 5000 } }],
      [dense],
    );
    expect(result.amountMinor).toBe(800);
  });

  it("🔴 the divisor is CONFIGURED, and changing it changes the bill", () => {
    // Carrier- and unit-specific: 5000 and 6000 are both common, and an air
    // carrier's differs from a road carrier's. A constant would be wrong for
    // somebody on day one and wrong invisibly.
    const at5000 = quote(
      [{ type: "volumetric_weight", config: { amountMinorPerKg: 100, divisor: 5000 } }],
      [bigLightBox],
    );
    const at6000 = quote(
      [{ type: "volumetric_weight", config: { amountMinorPerKg: 100, divisor: 6000 } }],
      [bigLightBox],
    );
    expect(at5000.amountMinor).toBe(2_000); // 19.2 → 20 kg
    expect(at6000.amountMinor).toBe(1_600); // 16.0 → 16 kg
  });

  it("falls back to actual weight when dimensions are missing, without failing (AC 4)", () => {
    // `readShippingDims` answers 0 for absent or malformed data, so the volume
    // is 0 and the maximum is the actual weight. The fallback arrives by
    // arithmetic rather than by a branch that could be got wrong — and a rate
    // engine that threw on incomplete product data would take the shop down.
    const noDims = line({ weightGrams: 3_000 });
    const result = quote(
      [{ type: "volumetric_weight", config: { amountMinorPerKg: 100, divisor: 5000 } }],
      [noDims],
    );
    expect(result.amountMinor).toBe(300);
    expect(result.available).toBe(true);
  });

  it("counts a line's quantity, because two boxes are twice the space", () => {
    const two = quote(
      [{ type: "volumetric_weight", config: { amountMinorPerKg: 100, divisor: 5000 } }],
      [line({ ...bigLightBox, quantity: 2 })],
    );
    expect(two.amountMinor).toBe(3_900); // 2 × 19.2 = 38.4 kg → 39 whole kg
  });

  it("refuses a divisor that cannot divide, at authoring time", () => {
    // Zero divides the parcel into an infinite billable weight, and there is no
    // sensible default to substitute — 5000 and 6000 are both common, so
    // picking one would be inventing the shop's carrier contract.
    expect(
      validateShippingRules([
        { type: "volumetric_weight", config: { amountMinorPerKg: 100, divisor: 0 } },
      ]),
    ).toMatchObject({
      key: "shipping.rule_positive_integer",
      params: { field: "divisor" },
    });
    expect(
      validateShippingRules([
        { type: "volumetric_weight", config: { amountMinorPerKg: 100, divisor: 5000 } },
      ]),
    ).toBeNull();
  });

  it("degrades a stored bad divisor to actual weight rather than to infinity", () => {
    // The read path's own answer for a rule authored before that validation
    // existed. Of the available failure modes here, billing on actual mass is
    // the only one that cannot overcharge a customer.
    const result = quote(
      [{ type: "volumetric_weight", config: { amountMinorPerKg: 100, divisor: 0 } }],
      [bigLightBox],
    );
    expect(result.available).toBe(true);
    expect(result.amountMinor).toBe(200); // 2 kg actual
  });
});

describe("fragile (AC 5, AC 6)", () => {
  it("🔴 reads from the entry's shipping group — the source the engine can SEE", () => {
    // D67.4a. The flag used to live on `ProductUnit`, which this context is not
    // built from; a rule against it would have been a rule against a value the
    // engine cannot reach.
    expect(readShippingDims({ shipping: { fragile: true } }).fragile).toBe(true);
    expect(readShippingDims({ shipping: {} }).fragile).toBe(false);
    // Strictly `true`, not truthy: a `BOOLEAN` field's stored JSON can be the
    // string "false", which is truthy, and a surcharge nobody asked for is a
    // customer overcharged.
    expect(readShippingDims({ shipping: { fragile: "false" } }).fragile).toBe(false);
  });

  it("🔴 changes the fee, because an attribute that changes nothing looks handled", () => {
    const rules = [
      { type: "flat", config: { amountMinor: 1_000 } },
      { type: "fragile_surcharge", config: { amountMinor: 500 } },
    ];
    expect(quote(rules, [line()]).amountMinor).toBe(1_000);
    expect(quote(rules, [line({ fragile: true })]).amountMinor).toBe(1_500);
  });

  it("charges the surcharge once per basket, not once per fragile line", () => {
    // The extra handling is a property of the PARCEL, not of each item in it.
    const rules = [
      { type: "flat", config: { amountMinor: 1_000 } },
      { type: "fragile_surcharge", config: { amountMinor: 500 } },
    ];
    const basket = [line({ fragile: true }), line({ fragile: true }), line()];
    expect(quote(rules, basket).amountMinor).toBe(1_500);
  });
});
