import { describe, expect, it } from "vitest";
import {
  applyCampaigns,
  campaignActiveAt,
  campaignMatches,
  campaignPercent,
  selectCampaigns,
  type ResolvedCampaign,
} from "./campaign.js";
import { resolvePrice, type PriceContext } from "./price-resolver.js";

/**
 * Campaigns (M29 T29.11). Two things under test throughout: a non-stackable
 * sale applies ALONE, and no combination of them can push a price below zero.
 */

const EUR = { code: "EUR", minorUnit: 2, symbol: "€" };
const USD = { code: "USD", minorUnit: 2, symbol: "$" };
const AT = new Date("2026-06-01T00:00:00.000Z");

function campaign(over: Partial<ResolvedCampaign> = {}): ResolvedCampaign {
  return {
    id: "c1",
    key: "summer",
    name: "Summer",
    discountKind: "PERCENT",
    value: 1000, // 10.00%
    currencyCode: null,
    scope: "ALL",
    targets: [],
    startsAt: null,
    endsAt: null,
    priority: 0,
    stackable: false,
    badgeLabel: "-10%",
    ...over,
  };
}

const SUBJECT = { entryId: "e1", typeKey: "product", termIds: ["t1"] };

describe("the window", () => {
  it("is open when both ends are open", () => {
    expect(campaignActiveAt(campaign(), AT)).toBe(true);
  });

  it("has not started before `startsAt`", () => {
    expect(campaignActiveAt(campaign({ startsAt: new Date("2026-07-01") }), AT)).toBe(false);
  });

  it("ends exactly at `endsAt` — the boundary instant is already over", () => {
    expect(campaignActiveAt(campaign({ endsAt: AT }), AT)).toBe(false);
    expect(campaignActiveAt(campaign({ endsAt: new Date(AT.getTime() + 1) }), AT)).toBe(true);
  });
});

describe("AC2 — targeting", () => {
  it("ALL matches everything", () => {
    expect(campaignMatches(campaign(), SUBJECT, EUR)).toBe(true);
  });

  it("CONTENT_TYPE matches only the listed types", () => {
    const scoped = campaign({ scope: "CONTENT_TYPE", targets: ["product"] });
    expect(campaignMatches(scoped, SUBJECT, EUR)).toBe(true);
    expect(campaignMatches(scoped, { ...SUBJECT, typeKey: "article" }, EUR)).toBe(false);
  });

  it("TERM matches an entry carrying any listed term", () => {
    const scoped = campaign({ scope: "TERM", targets: ["t1", "t9"] });
    expect(campaignMatches(scoped, SUBJECT, EUR)).toBe(true);
    expect(campaignMatches(scoped, { ...SUBJECT, termIds: ["t2"] }, EUR)).toBe(false);
    expect(campaignMatches(scoped, { entryId: "e1" }, EUR)).toBe(false);
  });

  it("ENTRY matches only the listed entries", () => {
    const scoped = campaign({ scope: "ENTRY", targets: ["e1"] });
    expect(campaignMatches(scoped, SUBJECT, EUR)).toBe(true);
    expect(campaignMatches(scoped, { entryId: "e2" }, EUR)).toBe(false);
  });

  it("PRICE_LIST matches only prices that came from one", () => {
    const scoped = campaign({ scope: "PRICE_LIST", targets: ["pl1"] });
    expect(campaignMatches(scoped, { ...SUBJECT, priceListId: "pl1" }, EUR)).toBe(true);
    expect(campaignMatches(scoped, SUBJECT, EUR)).toBe(false);
  });

  it("never subtracts an amount stated in another currency", () => {
    const fixed = campaign({ discountKind: "FIXED", value: 1000, currencyCode: "USD" });
    expect(campaignMatches(fixed, SUBJECT, USD)).toBe(true);
    expect(campaignMatches(fixed, SUBJECT, EUR)).toBe(false);
    // A percentage has no currency of its own, so it applies to any.
    expect(campaignMatches(campaign(), SUBJECT, USD)).toBe(true);
  });
});

describe("AC4 — selection & stacking", () => {
  it("a non-stackable winner applies alone", () => {
    const winner = campaign({ id: "a", key: "a", priority: 10, value: 2000 });
    const other = campaign({ id: "b", key: "b", priority: 5, stackable: true, value: 1000 });
    expect(selectCampaigns([other, winner], SUBJECT, EUR, AT).map((c) => c.key)).toEqual(["a"]);
  });

  it("stackable campaigns combine, strongest first", () => {
    const first = campaign({ id: "a", key: "a", priority: 10, stackable: true, value: 2000 });
    const second = campaign({ id: "b", key: "b", priority: 5, stackable: true, value: 1000 });
    expect(selectCampaigns([second, first], SUBJECT, EUR, AT).map((c) => c.key)).toEqual([
      "a",
      "b",
    ]);
  });

  it("a stackable winner does not drag a non-stackable one along", () => {
    const winner = campaign({ id: "a", key: "a", priority: 10, stackable: true });
    const loner = campaign({ id: "b", key: "b", priority: 5, stackable: false });
    expect(selectCampaigns([winner, loner], SUBJECT, EUR, AT).map((c) => c.key)).toEqual(["a"]);
  });

  it("breaks a priority tie by key, so the answer never wobbles", () => {
    const a = campaign({ id: "a", key: "aaa", priority: 5 });
    const b = campaign({ id: "b", key: "bbb", priority: 5 });
    expect(selectCampaigns([b, a], SUBJECT, EUR, AT)[0]?.key).toBe("aaa");
    expect(selectCampaigns([a, b], SUBJECT, EUR, AT)[0]?.key).toBe("aaa");
  });

  it("selects nothing when none match or none are in window", () => {
    expect(selectCampaigns([], SUBJECT, EUR, AT)).toEqual([]);
    expect(
      selectCampaigns([campaign({ endsAt: new Date("2026-01-01") })], SUBJECT, EUR, AT),
    ).toEqual([]);
  });
});

describe("the arithmetic", () => {
  const apply = (amount: number, campaigns: ResolvedCampaign[], maxDiscountBps = 9000) =>
    applyCampaigns(amount, campaigns, SUBJECT, EUR, AT, maxDiscountBps);

  it("takes a percentage off, in basis points", () => {
    expect(apply(120000, [campaign({ value: 1000 })])).toMatchObject({
      originalMinor: 120000,
      amountMinor: 108000,
    });
    // 12.5% — the reason basis points exist rather than a float percent.
    expect(apply(120000, [campaign({ value: 1250 })])?.amountMinor).toBe(105000);
  });

  it("takes a fixed amount off", () => {
    const fixed = campaign({ discountKind: "FIXED", value: 20000, currencyCode: "EUR" });
    expect(apply(120000, [fixed])?.amountMinor).toBe(100000);
  });

  it("overrides the price outright", () => {
    const override = campaign({
      discountKind: "PRICE_OVERRIDE",
      value: 99000,
      currencyCode: "EUR",
    });
    expect(apply(120000, [override])?.amountMinor).toBe(99000);
  });

  it("compounds stackable campaigns in order", () => {
    const a = campaign({ id: "a", key: "a", priority: 10, stackable: true, value: 1000 });
    const b = campaign({ id: "b", key: "b", priority: 5, stackable: true, value: 1000 });
    // 120000 → 108000 → 97200, not a flat 20%.
    const effect = apply(120000, [a, b]);
    expect(effect?.amountMinor).toBe(97200);
    expect(effect?.appliedKeys).toEqual(["a", "b"]);
  });

  it("🔴 #268: stacked campaigns never take off more than the ceiling together", () => {
    const sale = (key: string, over: Partial<ResolvedCampaign> = {}) =>
      campaign({ id: key, key, stackable: true, value: 6000, ...over });
    const two = [sale("a"), sale("b")];
    // 84% off together, held to 70%, and both still named.
    expect(apply(120000, two, 7000)).toMatchObject({ amountMinor: 36000, appliedKeys: ["a", "b"] });
    // Under the ceiling, they combine as they did.
    expect(apply(120000, two, 9000)?.amountMinor).toBe(19200);
    // Rounded so that the reduction never passes it: 70% of 101 is 70.7.
    expect(apply(101, two, 7000)?.amountMinor).toBe(31);
    const sums = [
      sale("a", { discountKind: "FIXED", value: 50000, currencyCode: "EUR" }),
      sale("b", { discountKind: "FIXED", value: 50000, currencyCode: "EUR" }),
    ];
    expect(apply(120000, sums, 7000)?.amountMinor).toBe(36000);
    expect(apply(120000, two, 0)?.amountMinor, "not dearer than either alone").toBe(48000);
  });

  it("#268: a campaign alone, and one that goes deeper than the ceiling by itself, are as written", () => {
    const override = campaign({
      key: "to-a-price",
      discountKind: "PRICE_OVERRIDE",
      value: 5000,
      currencyCode: "EUR",
      stackable: true,
      priority: 10,
    });
    expect(apply(120000, [override], 7000)?.amountMinor).toBe(5000);
    const with10 = [override, campaign({ id: "b", key: "b", stackable: true, value: 1000 })];
    expect(apply(120000, with10, 7000)?.amountMinor).toBe(5000);
  });

  it("AC8 — a sum that would go below zero leaves the price alone; one that lands on zero is free", () => {
    const huge = campaign({ discountKind: "FIXED", value: 999999, currencyCode: "EUR" });
    expect(apply(120000, [huge])).toBeNull();
    const exact = campaign({ discountKind: "FIXED", value: 120000, currencyCode: "EUR" });
    expect(apply(120000, [exact])).toMatchObject({ amountMinor: 0, clamped: true });
  });

  it("🔴 F-481: an override that does not undercut the price raises nothing and wears no badge", () => {
    const override = campaign({
      discountKind: "PRICE_OVERRIDE",
      value: 150000,
      currencyCode: "EUR",
    });
    expect(apply(120000, [override])).toBeNull();
    const same = campaign({ discountKind: "PRICE_OVERRIDE", value: 120000, currencyCode: "EUR" });
    expect(apply(120000, [same])).toBeNull();
  });

  it("🔴 F-482: stacked per-cent campaigns combine multiplicatively and never exceed 100% off", () => {
    const a = campaign({ id: "a", key: "a", priority: 10, stackable: true, value: 6000 });
    const b = campaign({ id: "b", key: "b", priority: 5, stackable: true, value: 6000 });
    const c = campaign({ id: "c", key: "c", priority: 1, stackable: true, value: 10000 });
    // 100000 → 40000 → 16000 (84% off, not 120%) → 0 (a 100% sale in the stack is the whole price).
    expect(apply(100000, [a, b])?.amountMinor).toBe(16000);
    const all = apply(100000, [a, b, c]);
    expect(all?.amountMinor).toBe(0);
    expect(all!.amountMinor).toBeGreaterThanOrEqual(0);
    expect(all!.amountMinor).toBeLessThanOrEqual(100000);
  });

  it("reports the leader's badge and end date for the storefront", () => {
    const endsAt = new Date("2026-09-01T00:00:00.000Z");
    const effect = apply(120000, [campaign({ badgeLabel: "-10%", endsAt })]);
    expect(effect).toMatchObject({ badgeLabel: "-10%", endsAt, campaignKey: "summer" });
  });

  it("returns null when nothing applies", () => {
    expect(apply(120000, [])).toBeNull();
  });

  it("expresses a PERCENT campaign as a human percentage", () => {
    expect(campaignPercent(campaign({ value: 1250 }))).toBe(12.5);
    expect(campaignPercent(campaign({ discountKind: "FIXED", currencyCode: "EUR" }))).toBeNull();
  });
});

describe("AC3 — the pricing precedence, in one place", () => {
  const ctx = (over: Partial<PriceContext> = {}): PriceContext => ({
    currency: EUR,
    baseCurrency: EUR,
    rate: null,
    at: AT,
    pricingEnabled: true,
    saleEnabled: true,
    ...over,
  });

  const authored = (amountMinor: number, priceListId: string | null = null) => ({
    currencyCode: "EUR",
    priceListId,
    amountMinor,
    compareAtMinor: null,
    validFrom: null,
    validTo: null,
    // M38 added `productUnitId` to `AuthoredPrice`. This helper was the one site
    // that missed it, because this file was typechecked by nothing until #549.
    productUnitId: null,
  });

  const BASE = { price_cents: 120000 };
  const subject = { entryId: "e1", typeKey: "product" };

  it("price list → campaign: the sale applies to the LIST price", () => {
    const price = resolvePrice(
      BASE,
      [authored(90000, "pl1")],
      ctx({ priceListId: "pl1", campaigns: [campaign({ value: 1000 })] }),
      subject,
    );
    // 90000 (list) − 10% = 81000, and the struck-through price is the list one.
    expect(price).toMatchObject({
      amountMinor: 81000,
      compareAtMinor: 90000,
      source: "price_list",
      onSale: true,
    });
  });

  it("🔴 F-148: a buyer's list price is what is converted, not the shelf price", () => {
    const price = resolvePrice(
      BASE,
      [authored(90000, "pl1")],
      ctx({ priceListId: "pl1", currency: USD, rate: { value: "2", at: AT } }),
      subject,
    );
    expect(price).toMatchObject({ amountMinor: 180000, source: "converted" });
  });

  it("applies to the base price when no list matches", () => {
    const price = resolvePrice(BASE, [], ctx({ campaigns: [campaign({ value: 1000 })] }), subject);
    expect(price).toMatchObject({ amountMinor: 108000, compareAtMinor: 120000, source: "base" });
  });

  it("keeps a higher authored “was” price rather than lowering it", () => {
    const price = resolvePrice(
      { price_cents: 100000, compare_at_cents: 150000 },
      [],
      ctx({ campaigns: [campaign({ value: 1000 })] }),
      subject,
    );
    expect(price).toMatchObject({ amountMinor: 90000, compareAtMinor: 150000 });
  });

  it("leaves the price alone when the campaign changes nothing", () => {
    const price = resolvePrice(BASE, [], ctx({ campaigns: [campaign({ value: 0 })] }), subject);
    expect(price).toMatchObject({ amountMinor: 120000, onSale: false });
    expect(price?.campaign).toBeUndefined();
  });

  it("does not touch a price when the caller names no subject", () => {
    const price = resolvePrice(BASE, [], ctx({ campaigns: [campaign({ value: 1000 })] }));
    expect(price?.amountMinor).toBe(120000);
  });

  it("AC3 — a campaign never drives the price below zero", () => {
    const huge = campaign({ discountKind: "FIXED", value: 999999, currencyCode: "EUR" });
    const price = resolvePrice(BASE, [], ctx({ campaigns: [huge] }), subject);
    expect(price).toMatchObject({ amountMinor: 120000, onSale: false });
    const exact = campaign({ discountKind: "FIXED", value: 120000, currencyCode: "EUR" });
    const free = resolvePrice(BASE, [], ctx({ campaigns: [exact] }), subject);
    expect(free).toMatchObject({ amountMinor: 0, onSale: true });
    expect(free?.campaign?.clamped).toBe(true);
  });
});
