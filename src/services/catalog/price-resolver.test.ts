import { describe, expect, it } from "vitest";
import {
  groupAuthoredByEntry,
  readBasePrice,
  resolvePrice,
  type AuthoredPrice,
  type PriceContext,
} from "./price-resolver.js";
import { validatePriceAmounts } from "./price-validation.js";

/**
 * Price precedence (M29 T29.9 AC1–AC3). The rule under test throughout: an
 * authored price is a statement, a converted one is arithmetic, and the two
 * must never be confused on the wire.
 */

const EUR = { code: "EUR", minorUnit: 2, symbol: "€" };
const USD = { code: "USD", minorUnit: 2, symbol: "$" };
const JPY = { code: "JPY", minorUnit: 0, symbol: "¥" };
const AT = new Date("2026-06-01T00:00:00.000Z");

function ctx(over: Partial<PriceContext> = {}): PriceContext {
  return {
    currency: EUR,
    baseCurrency: EUR,
    rate: null,
    at: AT,
    pricingEnabled: true,
    saleEnabled: true,
    ...over,
  };
}

function authored(over: Partial<AuthoredPrice> = {}): AuthoredPrice {
  return {
    currencyCode: "USD",
    priceListId: null,
    productUnitId: null,
    amountMinor: 139000,
    compareAtMinor: null,
    validFrom: null,
    validTo: null,
    ...over,
  };
}

const BASE = { price_cents: 120000 };

describe("resolvePrice — the base price", () => {
  it("AC1 — returns the base amount in the shop's own currency", () => {
    expect(resolvePrice(BASE, [], ctx())).toMatchObject({
      amountMinor: 120000,
      currency: EUR,
      source: "base",
      onSale: false,
    });
  });

  it("carries the struck-through price and the sale flag", () => {
    const price = resolvePrice({ price_cents: 100000, compare_at_cents: 130000 }, [], ctx());
    expect(price).toMatchObject({ compareAtMinor: 130000, onSale: true });
  });

  it("does not call a lower “was” price a sale", () => {
    const price = resolvePrice({ price_cents: 100000, compare_at_cents: 90000 }, [], ctx());
    expect(price?.onSale).toBe(false);
  });

  it("returns null when nothing is priced — never a zero", () => {
    expect(resolvePrice({}, [], ctx())).toBeNull();
    expect(resolvePrice({ price_cents: "1200" }, [], ctx())).toBeNull();
  });

  it("AC8 — returns null for every entry when pricing is switched off", () => {
    expect(resolvePrice(BASE, [authored()], ctx({ pricingEnabled: false }))).toBeNull();
  });
});

describe("resolvePrice — authored beats arithmetic", () => {
  it("AC2 — an authored price is returned verbatim, not converted", () => {
    const price = resolvePrice(
      BASE,
      [authored()],
      ctx({ currency: USD, rate: { value: "1.1", at: AT } }),
    );
    expect(price).toMatchObject({
      amountMinor: 139000,
      currency: USD,
      source: "authored",
      transactionCurrency: USD,
    });
    expect(price?.approximate).toBeUndefined();
  });

  it("ignores an authored price in a currency nobody asked for", () => {
    const price = resolvePrice(BASE, [authored()], ctx());
    expect(price?.source).toBe("base");
    expect(price?.amountMinor).toBe(120000);
  });

  it("prefers a price list over the entry's own authored price", () => {
    const rows = [authored(), authored({ priceListId: "vip", amountMinor: 99000 })];
    const price = resolvePrice(BASE, rows, ctx({ currency: USD, priceListId: "vip" }));
    expect(price).toMatchObject({ amountMinor: 99000, source: "price_list", priceListId: "vip" });
  });

  it("falls back to the entry's own row when the price list has none", () => {
    const price = resolvePrice(BASE, [authored()], ctx({ currency: USD, priceListId: "vip" }));
    expect(price).toMatchObject({ amountMinor: 139000, source: "authored" });
  });

  it("honours an authored row's effective window", () => {
    const future = [authored({ validFrom: new Date("2026-07-01T00:00:00.000Z") })];
    expect(resolvePrice(BASE, future, ctx({ currency: USD }))?.source).toBe("base");

    const expired = [authored({ validTo: new Date("2026-05-01T00:00:00.000Z") })];
    expect(resolvePrice(BASE, expired, ctx({ currency: USD }))?.source).toBe("base");

    const live = [
      authored({
        validFrom: new Date("2026-05-01T00:00:00.000Z"),
        validTo: new Date("2026-07-01T00:00:00.000Z"),
      }),
    ];
    expect(resolvePrice(BASE, live, ctx({ currency: USD }))?.source).toBe("authored");
  });

  it("prices an entry that has authored rows but no base price at all", () => {
    const rows = [authored({ currencyCode: "EUR", amountMinor: 150000 })];
    expect(resolvePrice({}, rows, ctx())).toMatchObject({
      amountMinor: 150000,
      source: "authored",
    });
  });

  it("converts an authored BASE-currency row when the reader wants another", () => {
    const rows = [authored({ currencyCode: "EUR", amountMinor: 150000 })];
    const price = resolvePrice({}, rows, ctx({ currency: USD, rate: { value: "1.1", at: AT } }));
    expect(price).toMatchObject({ amountMinor: 165000, source: "converted", approximate: true });
  });
});

describe("resolvePrice — conversion is a courtesy, and says so", () => {
  it("AC3 — converts the base price and flags it approximate", () => {
    const price = resolvePrice(BASE, [], ctx({ currency: USD, rate: { value: "1.1", at: AT } }));
    expect(price).toMatchObject({
      amountMinor: 132000,
      currency: USD,
      source: "converted",
      approximate: true,
      // What would actually be CHARGED does not change with the display.
      transactionCurrency: EUR,
    });
    expect(price?.rateUsedAt).toEqual(AT);
  });

  it("converts the struck-through price with the same rate", () => {
    const price = resolvePrice(
      { price_cents: 100000, compare_at_cents: 130000 },
      [],
      ctx({ currency: USD, rate: { value: "1.1", at: AT } }),
    );
    expect(price).toMatchObject({ amountMinor: 110000, compareAtMinor: 143000, onSale: true });
  });

  it("respects the target's minor unit — ¥ has no cents", () => {
    const price = resolvePrice(BASE, [], ctx({ currency: JPY, rate: { value: "160", at: AT } }));
    // €1,200.00 × 160 = ¥192,000 — and the minor amount IS 192000, not 19200000,
    // because JPY has no decimal places at all.
    expect(price).toMatchObject({ amountMinor: 192000, currency: JPY });
  });

  it("shows the honest base price when the pair has no rate", () => {
    const price = resolvePrice(BASE, [], ctx({ currency: USD, rate: null }));
    expect(price).toMatchObject({ amountMinor: 120000, currency: EUR, source: "base" });
    expect(price?.approximate).toBeUndefined();
  });
});

describe("readBasePrice", () => {
  it("accepts only non-negative integers", () => {
    expect(readBasePrice({ price_cents: 100, compare_at_cents: 200 })).toEqual({
      amountMinor: 100,
      compareAtMinor: 200,
    });
    expect(readBasePrice({ price_cents: -1 }).amountMinor).toBeNull();
    expect(readBasePrice({ price_cents: 10.5 }).amountMinor).toBeNull();
    expect(readBasePrice({}).amountMinor).toBeNull();
  });
});

describe("groupAuthoredByEntry", () => {
  it("buckets a flat batch by entry, preserving order", () => {
    const rows = [
      { ...authored(), entryId: "a" },
      { ...authored({ currencyCode: "EUR" }), entryId: "a" },
      { ...authored(), entryId: "b" },
    ];
    const grouped = groupAuthoredByEntry(rows);
    expect(grouped.get("a")).toHaveLength(2);
    expect(grouped.get("b")).toHaveLength(1);
    expect(grouped.get("c")).toBeUndefined();
  });
});

describe("validatePriceAmounts", () => {
  it("accepts a plain non-negative integer pair", () => {
    expect(validatePriceAmounts(100, 200)).toEqual({});
    expect(validatePriceAmounts(0, null)).toEqual({});
    expect(validatePriceAmounts(undefined, undefined)).toEqual({});
  });

  it("AC5 — rejects a fractional or negative amount", () => {
    expect(validatePriceAmounts(19.99, null)).toEqual({ amountMinor: "price.not_integer" });
    expect(validatePriceAmounts(-1, null)).toEqual({ amountMinor: "price.negative" });
    expect(validatePriceAmounts("100", null)).toEqual({ amountMinor: "price.not_a_number" });
    expect(validatePriceAmounts(Number.NaN, null)).toEqual({ amountMinor: "price.not_a_number" });
  });

  it("AC4 — rejects a “was” price below the price", () => {
    expect(validatePriceAmounts(100, 90)).toEqual({
      compareAtMinor: "price.compare_at_below_price",
    });
  });

  it("accepts an equal “was” price (not a sale, but not an error)", () => {
    expect(validatePriceAmounts(100, 100)).toEqual({});
  });

  it("names the fields the caller asked for", () => {
    expect(
      validatePriceAmounts(100, 90, { amount: "price_cents", compareAt: "compare_at_cents" }),
    ).toEqual({ compare_at_cents: "price.compare_at_below_price" });
  });
});

/**
 * A price row may belong to one UNIT of a product as well as to the product
 * (M38 T38.1c AC4). The unit is a fourth dimension on the SAME layering, not a
 * second pricing mechanism beside it — so a unit override still gets its price
 * list, its effective window and its campaigns.
 */
describe("resolvePrice — a unit's own price (M38 T38.1c)", () => {
  const UNIT_A = "pu_a";
  const UNIT_B = "pu_b";

  it("AC4 — two units differing only by options each resolve their own override", () => {
    const rows = [
      authored({ currencyCode: "EUR", amountMinor: 100000 }), // the product's
      authored({ currencyCode: "EUR", amountMinor: 110000, productUnitId: UNIT_A }),
      authored({ currencyCode: "EUR", amountMinor: 125000, productUnitId: UNIT_B }),
    ];
    expect(resolvePrice(BASE, rows, ctx({ productUnitId: UNIT_A }))).toMatchObject({
      amountMinor: 110000,
      source: "authored",
    });
    expect(resolvePrice(BASE, rows, ctx({ productUnitId: UNIT_B }))).toMatchObject({
      amountMinor: 125000,
    });
  });

  it("AC2 — a unit with no override of its own falls back to the product's price", () => {
    const rows = [authored({ currencyCode: "EUR", amountMinor: 100000 })];
    expect(resolvePrice(BASE, rows, ctx({ productUnitId: UNIT_A }))).toMatchObject({
      amountMinor: 100000,
      source: "authored",
    });
  });

  it("AC2 — a caller that knows nothing about units resolves exactly what it always did", () => {
    const rows = [
      authored({ currencyCode: "EUR", amountMinor: 100000 }),
      authored({ currencyCode: "EUR", amountMinor: 110000, productUnitId: UNIT_A }),
    ];
    // No `productUnitId` in the context: the product's own price, never a
    // unit's — a unit override must not leak into the product-level answer.
    expect(resolvePrice(BASE, rows, ctx())).toMatchObject({ amountMinor: 100000 });
  });

  it("keeps the price-list layer above the unit, as the documented precedence says", () => {
    const rows = [
      authored({ currencyCode: "EUR", amountMinor: 110000, productUnitId: UNIT_A }),
      authored({
        currencyCode: "EUR",
        amountMinor: 90000,
        priceListId: "pl_wholesale",
        productUnitId: UNIT_A,
      }),
      authored({ currencyCode: "EUR", amountMinor: 95000, priceListId: "pl_wholesale" }),
    ];
    // The wholesale buyer gets the unit's wholesale row, not its retail one.
    expect(
      resolvePrice(BASE, rows, ctx({ productUnitId: UNIT_A, priceListId: "pl_wholesale" })),
    ).toMatchObject({ amountMinor: 90000, source: "price_list", priceListId: "pl_wholesale" });
  });

  it("falls back to the PRODUCT's price-list row when the unit has none", () => {
    const rows = [
      authored({ currencyCode: "EUR", amountMinor: 110000, productUnitId: UNIT_A }),
      authored({ currencyCode: "EUR", amountMinor: 95000, priceListId: "pl_wholesale" }),
    ];
    expect(
      resolvePrice(BASE, rows, ctx({ productUnitId: UNIT_A, priceListId: "pl_wholesale" })),
    ).toMatchObject({ amountMinor: 95000, source: "price_list" });
  });
});
