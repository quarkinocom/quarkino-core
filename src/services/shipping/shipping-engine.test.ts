import { describe, expect, it } from "vitest";
import { matchZone, postcodeMatches, type MatchableZone } from "./zone-match.js";
import { quoteShipping } from "./quote.js";
import {
  addTestShippingRule,
  listShippingRuleTypes,
  removeTestShippingRule,
  shippingRuleWords,
  validateShippingRules,
} from "./rules/registry.js";
import { resolveMessage } from "../../i18n/message-catalog.js";
import { runInComposition } from "../../modules/composed.js";
import { firstPartyComposition } from "../../modules/first-party-units.js";
import type { Conversion, ShippingLine, ShippingQuoteContext } from "./rules/types.js";

/**
 * The shipping engine (M29 T29.21) — pure, so tested without a database. Zone
 * matching, each rule handler, and the quote composition.
 */

const EUR = { code: "EUR", minorUnit: 2, symbol: "€", symbolPosition: "BEFORE" as const };
/** When a stubbed conversion's rate was observed (#1087). */
const OBSERVED = new Date("2026-09-01T00:00:00.000Z");
const JPY = { code: "JPY", minorUnit: 0, symbol: "¥", symbolPosition: "BEFORE" as const };

const zone = (over: Partial<MatchableZone> & { id: string }): MatchableZone => ({
  countryCodes: [],
  regionCodes: [],
  postcodePatterns: [],
  matchesUnion: false,
  sortOrder: 0,
  ...over,
});

describe("postcodeMatches", () => {
  it("globs a prefix, case-insensitive", () => {
    expect(postcodeMatches("SW1*", "SW1A 1AA")).toBe(true);
    expect(postcodeMatches("sw1*", "SW1A 1AA")).toBe(true);
    expect(postcodeMatches("SW1*", "E1 6AN")).toBe(false);
  });
  it("treats `?` as one character", () => {
    expect(postcodeMatches("1001?", "10015")).toBe(true);
    expect(postcodeMatches("1001?", "100150")).toBe(false);
  });
  it("escapes regex metacharacters in the pattern", () => {
    expect(postcodeMatches("A.B", "AXB")).toBe(false);
    expect(postcodeMatches("A.B", "A.B")).toBe(true);
  });
});

describe("matchZone — most specific wins", () => {
  const zones = [
    zone({ id: "union", matchesUnion: true }),
    zone({ id: "country", countryCodes: ["GB"] }),
    zone({ id: "region", regionCodes: ["GB-LND"] }),
    zone({ id: "postcode", postcodePatterns: ["SW1*"] }),
  ];

  it("picks postcode over region over country over union", () => {
    expect(
      matchZone(zones, {
        countryCode: "GB",
        regionCode: "GB-LND",
        postcode: "SW1A 1AA",
        isUnionMember: true,
      })?.zone.id,
    ).toBe("postcode");
    expect(
      matchZone(zones, {
        countryCode: "GB",
        regionCode: "GB-LND",
        postcode: "E1 6AN",
        isUnionMember: true,
      })?.zone.id,
    ).toBe("region");
    expect(
      matchZone(zones, { countryCode: "GB", regionCode: null, postcode: null, isUnionMember: true })
        ?.zone.id,
    ).toBe("country");
    expect(
      matchZone([zones[0]!], {
        countryCode: "FR",
        regionCode: null,
        postcode: null,
        isUnionMember: true,
      })?.zone.id,
    ).toBe("union");
  });

  it("returns null when nothing matches (AC11)", () => {
    expect(
      matchZone(zones, {
        countryCode: "ZZ",
        regionCode: null,
        postcode: null,
        isUnionMember: false,
      }),
    ).toBeNull();
  });

  it("breaks a same-specificity tie by sortOrder", () => {
    const two = [
      zone({ id: "b", countryCodes: ["GB"], sortOrder: 2 }),
      zone({ id: "a", countryCodes: ["GB"], sortOrder: 1 }),
    ];
    expect(
      matchZone(two, { countryCode: "GB", regionCode: null, postcode: null, isUnionMember: false })
        ?.zone.id,
    ).toBe("a");
  });
});

// --- the quote engine ------------------------------------------------------

const line = (over: Partial<ShippingLine> = {}): ShippingLine => ({
  productId: "p",
  quantity: 1,
  unitPriceMinor: 10000,
  weightGrams: 0,
  lengthMm: 0,
  widthMm: 0,
  heightMm: 0,
  fragile: false,
  collectionIds: [],
  kind: "PHYSICAL",
  ...over,
});

function ctx(over: Partial<ShippingQuoteContext> = {}): ShippingQuoteContext {
  return {
    currency: EUR,
    destination: { countryCode: "IT", regionCode: null, postcode: null },
    lines: [line()],
    subtotalMinor: 10000,
    customerGroupKey: null,
    convert: (amountMinor) => ({ amountMinor, approximate: true, rateUsedAt: OBSERVED }),
    ...over,
  };
}

describe("quoteShipping — rate rules", () => {
  it("a flat rule sets the fee", () => {
    const q = quoteShipping([{ type: "flat", config: { amountMinor: 500 } }], ctx(), null);
    expect(q).toMatchObject({ available: true, amountMinor: 500, appliedRules: ["flat"] });
  });

  it("falls back to the per-zone rate when there are no rate rules", () => {
    const q = quoteShipping([], ctx(), { amountMinor: 4000, currency: "EUR" });
    expect(q).toMatchObject({ available: true, amountMinor: 4000, appliedRules: ["zone_flat"] });
  });

  it("AC6 — no rate rule AND no fallback ⇒ unavailable, not free", () => {
    const q = quoteShipping([], ctx(), null);
    expect(q.available).toBe(false);
    expect(q.amountMinor).toBe(0);
    expect(q.reasons[0]?.key).toBe("shipping.no_rate");
  });

  it("AC4 — tiered_by_weight prices the band the basket falls in", () => {
    const rule = {
      type: "tiered_by_weight",
      config: {
        tiers: [
          { upToGrams: 1000, amountMinor: 500 },
          { upToGrams: 5000, amountMinor: 900 },
          { amountMinor: 1500 },
        ],
      },
    };
    // 4.2kg ⇒ middle band.
    expect(
      quoteShipping([rule], ctx({ lines: [line({ weightGrams: 4200 })] }), null).amountMinor,
    ).toBe(900);
    // no weight ⇒ first band.
    expect(quoteShipping([rule], ctx(), null).amountMinor).toBe(500);
  });

  it("AC5 — free_over_threshold zeroes the running fee at the boundary, no float", () => {
    const rules = [
      { type: "flat", config: { amountMinor: 1000 } },
      { type: "free_over_threshold", config: { thresholdMinor: 20000 } },
    ];
    expect(quoteShipping(rules, ctx({ subtotalMinor: 19999 }), null).amountMinor).toBe(1000);
    expect(quoteShipping(rules, ctx({ subtotalMinor: 20000 }), null).amountMinor).toBe(0);
  });

  it("per_item multiplies by the item count; handling_fee adds on top", () => {
    const rules = [
      { type: "per_item", config: { amountMinor: 200 } },
      { type: "handling_fee", config: { amountMinor: 150 } },
    ];
    const q = quoteShipping(rules, ctx({ lines: [line({ quantity: 3 })] }), null);
    expect(q.amountMinor).toBe(200 * 3 + 150);
    expect(q.appliedRules).toEqual(["per_item", "handling_fee"]);
  });

  it("AC7 — a foreign-currency rate converts and is flagged approximate", () => {
    const convert = (amountMinor: number, from: string): Conversion =>
      from === "USD"
        ? { amountMinor: Math.round(amountMinor * 0.9), approximate: true, rateUsedAt: OBSERVED }
        : { amountMinor, approximate: false };
    const q = quoteShipping(
      [{ type: "flat", config: { amountMinor: 1000, currency: "USD" } }],
      ctx({ convert }),
      null,
    );
    expect(q.amountMinor).toBe(900);
    expect(q.approximate).toBe(true);
    // #1087 — and it says WHEN the rate it was converted at was observed.
    expect(q.rateUsedAt).toEqual(OBSERVED);
  });

  describe("#172 — a threshold may name its currency, and is converted as a fee is", () => {
    // One unit of XTH is 100 of the order's minor units per minor unit written.
    const convert = (amountMinor: number, from: string): Conversion =>
      from === "XTH"
        ? { amountMinor: amountMinor * 100, approximate: true, rateUsedAt: OBSERVED }
        : { unconvertible: true, from };
    const at = (subtotalMinor: number) => ctx({ convert, subtotalMinor });
    const flat = { type: "flat", config: { amountMinor: 1000 } };

    it("🔴 free_over_threshold: 200 XTH is 20000 here, not 200", () => {
      const rules = [
        flat,
        { type: "free_over_threshold", config: { thresholdMinor: 200, currency: "XTH" } },
      ];
      expect(quoteShipping(rules, at(19_999), null).amountMinor).toBe(1000);
      const free = quoteShipping(rules, at(20_000), null);
      // The threshold chose the fee and is no part of it: nothing approximate was charged.
      expect(free).toMatchObject({ available: true, amountMinor: 0, approximate: false });
    });

    it("🔴 order_value_range: both bounds are converted", () => {
      const rules = [
        flat,
        { type: "order_value_range", config: { minMinor: 50, maxMinor: 200, currency: "XTH" } },
      ];
      expect(quoteShipping(rules, at(4_999), null).reasons[0]?.key).toBe("shipping.gate_value_min");
      expect(quoteShipping(rules, at(5_000), null).available).toBe(true);
      expect(quoteShipping(rules, at(20_000), null).available).toBe(true);
      expect(quoteShipping(rules, at(20_001), null).reasons[0]?.key).toBe(
        "shipping.gate_value_max",
      );
    });

    it("🔴 tiered_by_price: `upToCurrency` is the bound's, `currency` stays the fee's", () => {
      const rules = [
        {
          type: "tiered_by_price",
          config: {
            tiers: [
              { upToMinor: 100, upToCurrency: "XTH", amountMinor: 900 },
              { amountMinor: 3, currency: "XTH" },
            ],
          },
        },
      ];
      expect(quoteShipping(rules, at(10_000), null)).toMatchObject({
        amountMinor: 900,
        approximate: false,
      });
      expect(quoteShipping(rules, at(10_001), null)).toMatchObject({
        amountMinor: 300,
        approximate: true,
      });
    });

    it("without the key, each is read in the order's currency, as before", () => {
      const rules = [flat, { type: "free_over_threshold", config: { thresholdMinor: 200 } }];
      expect(quoteShipping(rules, at(199), null).amountMinor).toBe(1000);
      expect(quoteShipping(rules, at(200), null).amountMinor).toBe(0);
    });

    it("🔴 with no rate for it, the method is unavailable, naming the currency", () => {
      const NOWHERE = "IRR";
      for (const rule of [
        { type: "free_over_threshold", config: { thresholdMinor: 1, currency: NOWHERE } },
        { type: "order_value_range", config: { minMinor: 1, currency: NOWHERE } },
        { type: "order_value_range", config: { maxMinor: 1, currency: NOWHERE } },
        {
          type: "tiered_by_price",
          config: { tiers: [{ upToMinor: 1, upToCurrency: NOWHERE, amountMinor: 1 }] },
        },
      ]) {
        const q = quoteShipping([flat, rule], at(10_000), null);
        expect(q.available, rule.type).toBe(false);
        expect(q.reasons, rule.type).toEqual([
          { key: "shipping.rate_not_convertible", params: { currency: NOWHERE } },
        ]);
      }
    });
  });

  it("🔴 #1087 — a fee is as current as its stalest input: the OLDEST observation is reported", () => {
    const older = new Date("2020-01-01T00:00:00.000Z");
    const convert = (amountMinor: number, from: string): Conversion =>
      from === "USD"
        ? { amountMinor, approximate: true, rateUsedAt: OBSERVED }
        : { amountMinor, approximate: true, rateUsedAt: older };
    const q = quoteShipping(
      [
        { type: "flat", config: { amountMinor: 1000, currency: "USD" } },
        { type: "handling_fee", config: { amountMinor: 200, currency: "GBP" } },
      ],
      ctx({ convert }),
      null,
    );
    expect(q.available).toBe(true);
    expect(q.rateUsedAt).toEqual(older);
  });

  it("🔴 #1087 — no rate to convert with is unavailable, naming the currency, never a figure in it", () => {
    const convert = (_amountMinor: number, from: string): Conversion => ({
      unconvertible: true,
      from,
    });
    // Through a rate rule…
    const byRule = quoteShipping(
      [{ type: "flat", config: { amountMinor: 5_000_000, currency: "IRR" } }],
      ctx({ convert }),
      null,
    );
    // …and through a zone's flat fallback.
    const byZone = quoteShipping([], ctx({ convert }), { amountMinor: 5_000_000, currency: "IRR" });
    for (const q of [byRule, byZone]) {
      expect(q.available).toBe(false);
      expect(q.amountMinor).toBe(0);
      expect(q.reasons).toEqual([
        { key: "shipping.rate_not_convertible", params: { currency: "IRR" } },
      ]);
    }
  });

  it("#1087 — a fee in the order currency reports no observation at all", () => {
    const q = quoteShipping([{ type: "flat", config: { amountMinor: 700 } }], ctx(), null);
    expect(q.approximate).toBe(false);
    expect(q.rateUsedAt).toBeNull();
  });

  it("AC13 — a 0-decimal currency keeps whole units", () => {
    const q = quoteShipping(
      [{ type: "flat", config: { amountMinor: 800 } }],
      ctx({ currency: JPY, subtotalMinor: 50000 }),
      null,
    );
    expect(Number.isInteger(q.amountMinor)).toBe(true);
    expect(q.amountMinor).toBe(800);
  });
});

describe("quoteShipping — provider_quote (T29.23)", () => {
  it("prices the method from an injected carrier quote", () => {
    const q = quoteShipping(
      [{ type: "provider_quote", config: { carrierKey: "acme" } }],
      ctx({ carrierQuote: { amountMinor: 1799, currency: "EUR" } }),
      null,
    );
    expect(q).toMatchObject({
      available: true,
      amountMinor: 1799,
      appliedRules: ["provider_quote"],
    });
  });

  it("AC2 — no live carrier quote ⇒ unavailable with carrier_unavailable, never €0 or a crash", () => {
    const q = quoteShipping(
      [{ type: "provider_quote", config: { carrierKey: "acme" } }],
      ctx({ carrierQuote: null }),
      { amountMinor: 500, currency: "EUR" },
    );
    expect(q.available).toBe(false);
    expect(q.amountMinor).toBe(0);
    expect(q.reasons[0]?.key).toBe("shipping.carrier_unavailable");
  });

  it("validates that carrierKey is present", () => {
    expect(validateShippingRules([{ type: "provider_quote", config: {} }])).toEqual({
      key: "shipping.rule_field_required",
      params: { index: 0, type: "provider_quote", field: "carrierKey" },
    });
  });
});

describe("quoteShipping — gate rules", () => {
  it("weight_range refuses an over-max basket with a reason", () => {
    const q = quoteShipping(
      [
        { type: "weight_range", config: { maxGrams: 1000 } },
        { type: "flat", config: { amountMinor: 500 } },
      ],
      ctx({ lines: [line({ weightGrams: 2000 })] }),
      null,
    );
    expect(q.available).toBe(false);
    expect(q.reasons[0]?.key).toBe("shipping.gate_weight_max");
  });

  it("order_value_range gates on the subtotal", () => {
    const rules = [
      { type: "order_value_range", config: { minMinor: 5000 } },
      { type: "flat", config: { amountMinor: 500 } },
    ];
    expect(quoteShipping(rules, ctx({ subtotalMinor: 4000 }), null).available).toBe(false);
    expect(quoteShipping(rules, ctx({ subtotalMinor: 6000 }), null).available).toBe(true);
  });

  it("AC9 — an unknown rule type makes the method unavailable, not a crash", () => {
    const q = quoteShipping([{ type: "made_up", config: {} }], ctx(), {
      amountMinor: 100,
      currency: "EUR",
    });
    expect(q.available).toBe(false);
    expect(q.reasons[0]).toMatchObject({
      key: "shipping.unknown_rule",
      params: { type: "made_up" },
    });
  });
});

describe("validateShippingRules (AC9/AC10 write path)", () => {
  it("accepts a valid list", () => {
    expect(
      validateShippingRules([
        { type: "flat", config: { amountMinor: 500 } },
        { type: "weight_range", config: { maxGrams: 1000 } },
      ]),
    ).toBeNull();
  });
  it("names the index and type of an unknown rule", () => {
    expect(validateShippingRules([{ type: "nope", config: {} }])).toEqual({
      key: "shipping.rule_type_unknown",
      params: { index: 0, type: "nope" },
    });
  });
  it("rejects a rule whose config fails its own validator", () => {
    expect(validateShippingRules([{ type: "flat", config: {} }])).toEqual({
      key: "shipping.rule_field_required",
      params: { index: 0, type: "flat", field: "amountMinor" },
    });
  });
  it("🔴 F-497: a fraction or a negative amount is refused, naming the field", () => {
    for (const amountMinor of [1.5, -100, "500"]) {
      expect(validateShippingRules([{ type: "flat", config: { amountMinor } }])).toEqual({
        key: "shipping.rule_field_not_whole",
        params: { index: 0, type: "flat", field: "amountMinor" },
      });
    }
    expect(
      validateShippingRules([
        { type: "tiered_by_weight", config: { tiers: [{ upToGrams: 100, amountMinor: -5 }] } },
      ]),
    ).toEqual({
      key: "shipping.rule_field_not_whole",
      params: { index: 0, type: "tiered_by_weight", field: "tiers[0].amountMinor" },
    });
  });
  it("🔴 F-497: a key the rule does not read is refused, not stored and ignored", () => {
    expect(
      validateShippingRules([{ type: "flat", config: { amountMinor: 500, ammountMinor: 5 } }]),
    ).toEqual({
      key: "shipping.rule_field_unknown",
      params: { index: 0, type: "flat", field: "ammountMinor" },
    });
  });
  it("rejects a non-array", () => {
    expect(validateShippingRules({})).toEqual({ key: "shipping.rules_not_a_list" });
  });

  it("🔴 #96: every problem a rule of the core can have is a key both catalogues hold", () => {
    const composition = firstPartyComposition();
    const seen = new Set<string>();
    for (const type of listShippingRuleTypes()) {
      for (const config of [{}, { amountMinorPerKg: 1, divisor: 0 }, { amountMinor: -1 }]) {
        const problem = validateShippingRules([{ type, config }]);
        if (!problem) continue;
        seen.add(problem.key);
        const words = shippingRuleWords(problem);
        for (const locale of ["en", "fa"]) {
          const said = runInComposition(composition, () => {
            const terms = Object.keys(words.terms ?? {}).map((name) => [name, "a label"]);
            const params = { ...problem.params, ...words.params, ...Object.fromEntries(terms) };
            return resolveMessage(problem.key, locale, { params, fallback: "" });
          });
          expect(said, `${type} in ${locale}: ${problem.key}`).not.toBe("");
          expect(said, `${type} in ${locale} leaves a value out`).not.toMatch(/\{\w+\}/);
        }
      }
    }
    expect([...seen].sort()).toEqual([
      "shipping.rule_field_not_whole",
      "shipping.rule_field_required",
      "shipping.rule_field_unknown",
      "shipping.rule_one_of_required",
      "shipping.rule_positive_integer",
      "shipping.rule_tiers_required",
    ]);
  });
  it("a module's rule may still answer with a sentence, which is shown as written", () => {
    addTestShippingRule({
      type: "probe_sentence",
      kind: "gate",
      validate: () => "The moon is wrong.",
      evaluate: () => ({ ok: true }),
    });
    try {
      expect(validateShippingRules([{ type: "probe_sentence", config: {} }])).toEqual({
        key: "shipping.rule_config_invalid",
        params: { index: 0, type: "probe_sentence", reason: "The moon is wrong." },
      });
    } finally {
      removeTestShippingRule("probe_sentence");
    }
  });
});
