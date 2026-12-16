import { describe, expect, it } from "vitest";
import { computeTax, type TaxRateSet } from "../../src/services/commerce/tax/compute.js";
import type { MoneyCurrency } from "../../src/lib/money/money.js";

/**
 * Two rates that call themselves the same tax are TWO LINES on an invoice.
 *
 * `mergeBreakdowns` used to key components by `key` alone, so a 22% "vat" and a
 * 10% "vat" collapsed into one row that kept whichever percent it happened to
 * see first. The total stayed right and the explanation of it became a fiction:
 * an invoice printing "VAT 22% €181.69" when €1.36 of that was charged at 10%.
 *
 * `order-money.ts` already merges the two-place-of-supply case by key AND
 * percent, with that reasoning written down. This is the same rule one layer
 * down, where it was missing.
 *
 * It is currently unreachable through any application path, because no
 * shipping method's or line's own tax class is ever resolved to a rate — every
 * component in one `computeTax` call necessarily comes from the default class.
 * #550 makes it reachable, which is how it was found.
 */
const EUR: MoneyCurrency = { code: "EUR", minorUnit: 2 } as MoneyCurrency;

describe("the tax breakdown keeps two rates apart (#550)", () => {
  const rates: TaxRateSet = {
    standard: [{ key: "vat", label: "VAT", percent: 22, compound: false, kind: "ADD_ON" }],
    reduced: [{ key: "vat", label: "VAT", percent: 10, compound: false, kind: "ADD_ON" }],
  };

  it("prints one row per RATE, not one per tax name", () => {
    const result = computeTax({
      currency: EUR,
      behavior: "EXCLUSIVE",
      defaultClassKey: "standard",
      rates,
      lines: [
        { id: "goods", amountMinor: 100000, taxClassKey: "standard" },
        { id: "book", amountMinor: 20000, taxClassKey: "reduced" },
      ],
    });

    // €1000 at 22% is €220; €200 at 10% is €20. Two rows, and they add up.
    expect(result.breakdown.map((component) => [component.percent, component.amountMinor])).toEqual(
      [
        [22, 22000],
        [10, 2000],
      ],
    );
    expect(result.breakdown.reduce((sum, c) => sum + c.amountMinor, 0)).toBe(result.taxMinor);
    expect(result.taxMinor).toBe(24000);
  });

  it("still merges two components that ARE the same rate", () => {
    const result = computeTax({
      currency: EUR,
      behavior: "EXCLUSIVE",
      defaultClassKey: "standard",
      rates,
      lines: [
        { id: "one", amountMinor: 100000, taxClassKey: "standard" },
        { id: "two", amountMinor: 50000, taxClassKey: "standard" },
      ],
    });
    // Same key, same percent — one row, as it always was.
    expect(result.breakdown).toHaveLength(1);
    expect(result.breakdown[0]).toMatchObject({ percent: 22, amountMinor: 33000 });
  });

  it("keeps the SHIPPING fee's own rate apart from the goods'", () => {
    const result = computeTax({
      currency: EUR,
      behavior: "EXCLUSIVE",
      defaultClassKey: "standard",
      rates,
      lines: [{ id: "goods", amountMinor: 100000 }],
      shipping: { amountMinor: 1500, basis: "own_class", taxClassKey: "reduced" },
    });

    // This is the shape #550 produces once the method's class actually resolves:
    // the goods at 22%, the courier at 10%, and an invoice that can explain the
    // difference between them.
    expect(result.breakdown.map((component) => [component.percent, component.amountMinor])).toEqual(
      [
        [22, 22000],
        [10, 150],
      ],
    );
    expect(result.grossMinor).toBe(123650);
  });
});
