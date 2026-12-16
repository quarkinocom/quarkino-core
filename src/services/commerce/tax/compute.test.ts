import { describe, expect, it } from "vitest";
import { computeTax, type ComputeTaxInput, type TaxResult } from "./compute.js";
import type { MoneyCurrency } from "../../../lib/money/money.js";
import type { TaxComponent } from "./types.js";

/**
 * M29 T29.7 — the tax engine's conformance suite. This file IS the contract:
 * every documented behaviour has a case with a stated expected number, and the
 * invariants are property-tested over random baskets rather than assumed.
 *
 * The headline case is the regression one — with the default shipped configuration
 * the engine must reproduce, to the cent, what the hardcoded `1.22` produced.
 */

const EUR: MoneyCurrency = { code: "EUR", minorUnit: 2, symbol: "€", roundingMode: "HALF_UP" };
const JPY: MoneyCurrency = { code: "JPY", minorUnit: 0, symbol: "¥" };

const vat = (percent: number): TaxComponent[] => [{ key: "vat", label: "VAT", percent }];
const iran: TaxComponent[] = [
  { key: "vat", label: "Value added", percent: 9 },
  { key: "municipality", label: "Municipality", percent: 1 },
];
const canada: TaxComponent[] = [
  { key: "gst", label: "GST", percent: 5 },
  { key: "qst", label: "QST", percent: 9.975, compound: true },
];

function run(input: Partial<ComputeTaxInput> & { lines: ComputeTaxInput["lines"] }): TaxResult {
  return computeTax({
    currency: EUR,
    behavior: "INCLUSIVE",
    rates: { standard: vat(22) },
    defaultClassKey: "standard",
    ...input,
  });
}

/** Every result must satisfy these, whatever the configuration. */
function assertInvariants(result: TaxResult, untaxedShipping = 0, afterTaxDiscount = 0): void {
  const lineNet = result.lines.reduce((s, l) => s + l.netMinor, 0);
  const lineTax = result.lines.reduce((s, l) => s + l.taxMinor, 0);
  const shippingNet = result.shipping?.untaxed ? 0 : (result.shipping?.netMinor ?? 0);
  const shippingTax = result.shipping?.untaxed ? 0 : (result.shipping?.taxMinor ?? 0);

  expect(lineNet + shippingNet).toBe(result.netMinor);
  expect(lineTax + shippingTax).toBe(result.taxMinor);
  expect(result.netMinor + result.taxMinor + untaxedShipping - afterTaxDiscount).toBe(
    result.grossMinor,
  );
  expect(result.breakdown.reduce((s, c) => s + c.amountMinor, 0)).toBe(result.taxMinor);
  for (const value of [result.netMinor, result.taxMinor, result.grossMinor]) {
    expect(Number.isSafeInteger(value)).toBe(true);
  }
}

describe("🔴 an unresolvable tax class falls back rather than throwing (#904 AC6)", () => {
  /**
   * `componentsFor` is a PURE computation and must stay one.
   *
   * #904 is that a shipping method could be stored with a `taxClassKey` naming
   * no class, and the fee was then charged under whatever this falls back to.
   * The tempting repair is to make this resolver strict — and it is the wrong
   * one: a misconfiguration would become a **failed checkout** for every
   * customer of that shop, which is worse than the wrong rate it replaces. The
   * gap was always upstream, and that is where #904 closed it.
   *
   * Pinned here so the next reader knows the fallback is load-bearing and
   * deliberate rather than an oversight nobody got to.
   */
  it("an unknown shipping class is charged at the order's default, not refused", () => {
    const result = run({
      lines: [{ id: "a", amountMinor: 120000 }],
      shipping: {
        amountMinor: 6000,
        basis: "proportional",
        taxClassKey: "class-that-never-existed",
      },
    });
    // Byte for byte the numbers of the same basket with no class pinned at all.
    expect(result.netMinor).toBe(103279);
    expect(result.taxMinor).toBe(22721);
    expect(result.grossMinor).toBe(126000);
    assertInvariants(result);
  });

  it("and so is an unknown class on a LINE — the same rule, both places", () => {
    const result = run({
      lines: [{ id: "a", amountMinor: 120000, taxClassKey: "class-that-never-existed" }],
    });
    expect(result.netMinor).toBe(98361);
    expect(result.taxMinor).toBe(21639);
    assertInvariants(result);
  });

  it("the control: a class that DOES resolve is charged at its own rate", () => {
    // Without this, the two cases above are satisfied by an engine that ignores
    // `taxClassKey` entirely and always charges the default.
    const result = computeTax({
      currency: EUR,
      behavior: "INCLUSIVE",
      rates: { standard: vat(22), reduced: vat(10) },
      defaultClassKey: "standard",
      lines: [{ id: "a", amountMinor: 120000, taxClassKey: "reduced" }],
    });
    expect(result.taxMinor).toBe(10909);
    expect(result.taxMinor).not.toBe(21639);
    assertInvariants(result);
  });
});

describe("regression against the pre-M29 hardcoded 22%", () => {
  it("reproduces the inclusive goods-only numbers exactly", () => {
    const result = run({ lines: [{ id: "a", amountMinor: 120000 }] });
    expect(result.netMinor).toBe(98361);
    expect(result.taxMinor).toBe(21639);
    expect(result.grossMinor).toBe(120000);
    assertInvariants(result);
  });

  it("reproduces goods + VAT-inclusive shipping (the old `shippingVatInclusive: true`)", () => {
    const result = run({
      lines: [{ id: "a", amountMinor: 120000 }],
      shipping: { amountMinor: 6000, basis: "proportional" },
    });
    expect(result.netMinor).toBe(103279);
    expect(result.taxMinor).toBe(22721);
    expect(result.grossMinor).toBe(126000);
    assertInvariants(result);
  });

  it("reproduces goods + untaxed shipping (the old `shippingVatInclusive: false`)", () => {
    const result = run({
      lines: [{ id: "a", amountMinor: 120000 }],
      shipping: { amountMinor: 6000, basis: "none" },
    });
    expect(result.netMinor).toBe(98361);
    expect(result.taxMinor).toBe(21639);
    expect(result.grossMinor).toBe(126000);
    // The documented shape for untaxed shipping: net + tax == gross − shipping.
    expect(result.netMinor + result.taxMinor).toBe(result.grossMinor - 6000);
    assertInvariants(result, 6000);
  });

  it("reproduces the post-discount base (the owner's 2026-08-09 decision)", () => {
    const result = run({
      lines: [{ id: "a", amountMinor: 120000 }],
      discounts: [{ amountMinor: 20000 }],
    });
    expect(result.grossMinor).toBe(100000);
    expect(result.netMinor).toBe(81967); // round(100000 / 1.22)
    expect(result.taxMinor).toBe(18033);
    assertInvariants(result);
  });
});

describe("behaviours", () => {
  it("NONE produces no tax and no tax line at all", () => {
    const result = run({ behavior: "NONE", lines: [{ id: "a", amountMinor: 120000 }] });
    expect(result.taxMinor).toBe(0);
    expect(result.netMinor).toBe(120000);
    expect(result.grossMinor).toBe(120000);
    expect(result.breakdown).toEqual([]); // never a "€0 tax" row
    assertInvariants(result);
  });

  it("EXCLUSIVE adds the tax on top", () => {
    const result = run({ behavior: "EXCLUSIVE", lines: [{ id: "a", amountMinor: 100000 }] });
    expect(result.netMinor).toBe(100000);
    expect(result.taxMinor).toBe(22000);
    expect(result.grossMinor).toBe(122000);
    assertInvariants(result);
  });

  it("INCLUSIVE backs the tax out of the price", () => {
    const result = run({ lines: [{ id: "a", amountMinor: 122000 }] });
    expect(result.netMinor).toBe(100000);
    expect(result.taxMinor).toBe(22000);
    expect(result.grossMinor).toBe(122000);
    assertInvariants(result);
  });

  it("treats a rate with no components as untaxed", () => {
    const result = run({ rates: { standard: [] }, lines: [{ id: "a", amountMinor: 5000 }] });
    expect(result.taxMinor).toBe(0);
    assertInvariants(result);
  });
});

describe("named and compound components", () => {
  it("splits a multi-component tax so the parts sum to the whole", () => {
    const result = run({
      behavior: "EXCLUSIVE",
      rates: { standard: iran },
      lines: [{ id: "a", amountMinor: 100000 }],
    });
    expect(result.taxMinor).toBe(10000); // 9% + 1%
    expect(result.breakdown.map((c) => [c.key, c.amountMinor])).toEqual([
      ["vat", 9000],
      ["municipality", 1000],
    ]);
    assertInvariants(result);
  });

  it("compounds correctly (GST then QST on top)", () => {
    const result = run({
      behavior: "EXCLUSIVE",
      rates: { standard: canada },
      lines: [{ id: "a", amountMinor: 100000 }],
    });
    expect(result.breakdown.map((c) => [c.key, c.amountMinor])).toEqual([
      ["gst", 5000],
      ["qst", 10474], // 9.975% of 105000, half-up
    ]);
    expect(result.taxMinor).toBe(15474);
    expect(result.grossMinor).toBe(115474);
    assertInvariants(result);
  });

  it("keeps the parts summing to the whole for an INCLUSIVE multi-component rate", () => {
    for (const amount of [100000, 99999, 12345, 7, 1]) {
      const result = run({ rates: { standard: iran }, lines: [{ id: "a", amountMinor: amount }] });
      expect(result.breakdown.reduce((s, c) => s + c.amountMinor, 0)).toBe(result.taxMinor);
      expect(result.netMinor + result.taxMinor).toBe(amount);
    }
  });

  it("applies components in priority order", () => {
    const result = run({
      behavior: "EXCLUSIVE",
      rates: {
        standard: [
          { key: "second", percent: 10, priority: 2 },
          { key: "first", percent: 5, priority: 1 },
        ],
      },
      lines: [{ id: "a", amountMinor: 100000 }],
    });
    expect(result.breakdown.map((c) => c.key)).toEqual(["first", "second"]);
  });
});

describe("withholding is not a price", () => {
  const withIran: TaxComponent[] = [
    { key: "vat", label: "Value added", percent: 9 },
    { key: "municipality", label: "Municipality", percent: 1 },
    { key: "withholding", label: "Withholding", percent: 3, kind: "WITHHOLDING" },
  ];

  it("never adds a withholding component to what the buyer pays", () => {
    const result = run({
      behavior: "EXCLUSIVE",
      rates: { standard: withIran },
      lines: [{ id: "a", amountMinor: 100000 }],
    });
    // 9% + 1% on the buyer; the 3% is NOT in the price (Quark adds all three).
    expect(result.taxMinor).toBe(10000);
    expect(result.grossMinor).toBe(110000);
    expect(result.breakdown.map((c) => c.key)).toEqual(["vat", "municipality"]);
    assertInvariants(result);
  });

  it("reports it separately, computed on the seller's net", () => {
    const result = run({
      behavior: "EXCLUSIVE",
      rates: { standard: withIran },
      lines: [{ id: "a", amountMinor: 100000 }],
    });
    expect(result.withholdingMinor).toBe(3000);
    expect(result.withholdingBreakdown).toEqual([
      { key: "withholding", label: "Withholding", percent: 3, amountMinor: 3000 },
    ]);
  });

  it("assesses it on the ex-tax net for an inclusive price", () => {
    const result = run({
      rates: { standard: withIran },
      lines: [{ id: "a", amountMinor: 110000 }],
    });
    expect(result.netMinor).toBe(100000);
    expect(result.withholdingMinor).toBe(3000); // 3% of the NET, not of the gross
  });

  it("is not withheld on an exempt line or an untaxed shop", () => {
    expect(
      run({
        behavior: "NONE",
        rates: { standard: withIran },
        lines: [{ id: "a", amountMinor: 100000 }],
      }).withholdingMinor,
    ).toBe(0);
    expect(
      run({
        behavior: "EXCLUSIVE",
        rates: { standard: withIran },
        lines: [{ id: "a", amountMinor: 100000, exempt: true }],
      }).withholdingMinor,
    ).toBe(0);
  });
});

describe("rounding", () => {
  const threeLines = [
    { id: "a", amountMinor: 333 },
    { id: "b", amountMinor: 333 },
    { id: "c", amountMinor: 333 },
  ];

  it("rounds per line by default", () => {
    const result = run({
      behavior: "EXCLUSIVE",
      rates: { standard: vat(19) },
      lines: threeLines,
      rounding: { strategy: "per_line" },
    });
    // 63.27 → 63 each, summed.
    expect(result.lines.map((l) => l.taxMinor)).toEqual([63, 63, 63]);
    expect(result.taxMinor).toBe(189);
    assertInvariants(result);
  });

  it("rounds once per order when asked, and still sums", () => {
    const result = run({
      behavior: "EXCLUSIVE",
      rates: { standard: vat(19) },
      lines: threeLines,
      rounding: { strategy: "per_order" },
    });
    // 999 × 19% = 189.81 → 190, one more than rounding each line first.
    expect(result.taxMinor).toBe(190);
    expect(result.lines.reduce((s, l) => s + l.taxMinor, 0)).toBe(190);
    assertInvariants(result);
  });

  it("honors the rounding mode at a half boundary", () => {
    const half = { id: "a", amountMinor: 10 };
    const up = run({
      behavior: "EXCLUSIVE",
      rates: { standard: vat(5) },
      lines: [half],
      rounding: { mode: "HALF_UP" },
    });
    const even = run({
      behavior: "EXCLUSIVE",
      rates: { standard: vat(5) },
      lines: [half],
      rounding: { mode: "HALF_EVEN" },
    });
    expect(up.taxMinor).toBe(1); // 0.5 → 1
    expect(even.taxMinor).toBe(0); // 0.5 → 0 (even)
  });
});

describe("shipping bases", () => {
  const lines = [
    { id: "a", amountMinor: 100000 },
    { id: "b", amountMinor: 50000, taxClassKey: "reduced" },
  ];
  const rates = { standard: vat(22), reduced: vat(10) };

  it("proportional splits shipping across the lines it delivers", () => {
    const result = run({
      behavior: "EXCLUSIVE",
      rates,
      lines,
      shipping: { amountMinor: 3000, basis: "proportional" },
    });
    // 2/3 of the shipping rides at 22%, 1/3 at 10%.
    expect(result.shipping?.untaxed).toBe(false);
    expect(result.taxMinor).toBe(22000 + 5000 + 440 + 100);
    assertInvariants(result);
  });

  it("highest_rate taxes shipping at the steepest line rate", () => {
    const result = run({
      behavior: "EXCLUSIVE",
      rates,
      lines,
      shipping: { amountMinor: 3000, basis: "highest_rate" },
    });
    expect(result.shipping?.taxMinor).toBe(660); // 22% of 3000
    assertInvariants(result);
  });

  it("own_class taxes shipping at its own class", () => {
    const result = run({
      behavior: "EXCLUSIVE",
      rates,
      lines,
      shipping: { amountMinor: 3000, basis: "own_class", taxClassKey: "reduced" },
    });
    expect(result.shipping?.taxMinor).toBe(300); // 10% of 3000
    assertInvariants(result);
  });

  it("none leaves shipping outside both net and tax", () => {
    const result = run({
      behavior: "EXCLUSIVE",
      rates,
      lines,
      shipping: { amountMinor: 3000, basis: "none" },
    });
    expect(result.shipping).toMatchObject({ untaxed: true, netMinor: 0, taxMinor: 0 });
    expect(result.netMinor).toBe(150000);
    expect(result.grossMinor).toBe(150000 + 27000 + 3000);
    assertInvariants(result, 3000);
  });

  it("does not tax shipping when every line is exempt", () => {
    const result = run({
      behavior: "EXCLUSIVE",
      rates,
      lines: [{ id: "a", amountMinor: 100000, exempt: true }],
      shipping: { amountMinor: 3000, basis: "highest_rate" },
    });
    expect(result.taxMinor).toBe(0);
    assertInvariants(result);
  });
});

describe("discounts", () => {
  it("before_tax reduces the taxable base", () => {
    const result = run({
      behavior: "EXCLUSIVE",
      lines: [{ id: "a", amountMinor: 100000 }],
      discounts: [{ amountMinor: 20000 }],
      discountTreatment: "before_tax",
    });
    expect(result.netMinor).toBe(80000);
    expect(result.taxMinor).toBe(17600);
    expect(result.grossMinor).toBe(97600);
    assertInvariants(result);
  });

  it("after_tax leaves the base alone and reduces the payable total", () => {
    const result = run({
      behavior: "EXCLUSIVE",
      lines: [{ id: "a", amountMinor: 100000 }],
      discounts: [{ amountMinor: 20000 }],
      discountTreatment: "after_tax",
    });
    expect(result.netMinor).toBe(100000);
    expect(result.taxMinor).toBe(22000); // taxed on the full price
    expect(result.grossMinor).toBe(102000); // 122000 − 20000
    assertInvariants(result, 0, 20000);
  });

  it("applies a line-scoped discount to that line only", () => {
    const result = run({
      behavior: "EXCLUSIVE",
      lines: [
        { id: "a", amountMinor: 100000 },
        { id: "b", amountMinor: 100000 },
      ],
      discounts: [{ amountMinor: 50000, lineId: "a" }],
    });
    expect(result.lines[0]?.netMinor).toBe(50000);
    expect(result.lines[1]?.netMinor).toBe(100000);
    assertInvariants(result);
  });

  it("allocates an order-level discount across lines without losing a unit", () => {
    const result = run({
      behavior: "EXCLUSIVE",
      lines: [
        { id: "a", amountMinor: 3333 },
        { id: "b", amountMinor: 3333 },
        { id: "c", amountMinor: 3334 },
      ],
      discounts: [{ amountMinor: 1000 }],
    });
    expect(result.netMinor).toBe(9000);
    assertInvariants(result);
  });

  it("never discounts a line below zero", () => {
    const result = run({
      behavior: "EXCLUSIVE",
      lines: [{ id: "a", amountMinor: 1000 }],
      discounts: [{ amountMinor: 5000 }],
    });
    expect(result.netMinor).toBe(0);
    expect(result.taxMinor).toBe(0);
    assertInvariants(result);
  });
});

describe("exemptions and zero rating", () => {
  it("keeps an exempt line in net but out of the tax base", () => {
    const result = run({
      behavior: "EXCLUSIVE",
      lines: [
        { id: "a", amountMinor: 100000 },
        { id: "b", amountMinor: 50000, exempt: true },
      ],
    });
    expect(result.taxMinor).toBe(22000);
    expect(result.netMinor).toBe(150000);
    expect(result.exemptAmountMinor).toBe(50000);
    assertInvariants(result);
  });

  it("zero-rates with a stated reason — not the same as an untaxed shop", () => {
    const result = run({
      behavior: "EXCLUSIVE",
      lines: [{ id: "a", amountMinor: 100000 }],
      zeroRated: { reason: "reverse_charge" },
    });
    expect(result.taxMinor).toBe(0);
    expect(result.zeroRatedReason).toBe("reverse_charge");
    expect(result.netMinor).toBe(100000);
    assertInvariants(result);
  });

  it("backs an inclusive price out to its net when the sale is zero-rated", () => {
    const result = run({
      lines: [{ id: "a", amountMinor: 122000 }],
      zeroRated: { reason: "export" },
    });
    // The B2B buyer pays the ex-tax amount rather than a VAT-inclusive price:
    // keeping the gross would collect a tax that is never remitted (T29.8).
    expect(result.netMinor).toBe(100000);
    expect(result.taxMinor).toBe(0);
    expect(result.grossMinor).toBe(100000);
    expect(result.withholdingMinor).toBe(0);
    expect(result.zeroRatedReason).toBe("export");
  });

  it("keeps the gross when the seller opts out of backing the tax out", () => {
    const result = run({
      lines: [{ id: "a", amountMinor: 122000 }],
      zeroRated: { reason: "export", backOutInclusivePrice: false },
    });
    expect(result.netMinor).toBe(122000);
    expect(result.grossMinor).toBe(122000);
    expect(result.taxMinor).toBe(0);
  });

  it("has nothing to back out of an EXCLUSIVE price — it never included the tax", () => {
    const result = computeTax({
      currency: EUR,
      behavior: "EXCLUSIVE",
      rates: { standard: vat(22) },
      defaultClassKey: "standard",
      lines: [{ id: "a", amountMinor: 100000 }],
      zeroRated: { reason: "reverse_charge" },
    });
    expect(result.netMinor).toBe(100000);
    expect(result.taxMinor).toBe(0);
    expect(result.grossMinor).toBe(100000);
  });

  it("leaves an exempt line alone even under a zero rating", () => {
    const result = run({
      lines: [{ id: "a", amountMinor: 122000, exempt: true }],
      zeroRated: { reason: "export" },
    });
    expect(result.netMinor).toBe(122000);
    expect(result.exemptAmountMinor).toBe(122000);
  });
});

describe("currencies and signs", () => {
  it("works in a 0-decimal currency without dividing by 100", () => {
    const result = computeTax({
      currency: JPY,
      behavior: "EXCLUSIVE",
      rates: { standard: vat(10) },
      defaultClassKey: "standard",
      lines: [{ id: "a", amountMinor: 19200 }],
    });
    expect(result.netMinor).toBe(19200);
    expect(result.taxMinor).toBe(1920);
    expect(result.grossMinor).toBe(21120);
    expect(result.currency).toBe("JPY");
    assertInvariants(result);
  });

  it("mirrors a sale for a refund (negative amounts)", () => {
    const sale = run({ lines: [{ id: "a", amountMinor: 126000 }] });
    const refund = run({ lines: [{ id: "a", amountMinor: -126000 }] });
    expect(refund.netMinor).toBe(-sale.netMinor);
    expect(refund.taxMinor).toBe(-sale.taxMinor);
    expect(refund.grossMinor).toBe(-sale.grossMinor);
  });

  it("handles an empty basket and a zero-amount line", () => {
    expect(run({ lines: [] })).toMatchObject({ netMinor: 0, taxMinor: 0, grossMinor: 0 });
    expect(run({ lines: [{ id: "a", amountMinor: 0 }] }).taxMinor).toBe(0);
  });
});

/**
 * The conformance table: one row per (behaviour × component shape × amount)
 * with a stated expected result. Adding a case here is how a new tax situation
 * gets pinned down — the table is the specification, the engine follows it.
 */
describe("conformance table", () => {
  const cases: [string, ComputeTaxInput["behavior"], TaxComponent[], number, number, number][] = [
    // name,                        behaviour,   components,  amount,  net,     tax
    ["exclusive 22%", "EXCLUSIVE", vat(22), 10000, 10000, 2200],
    ["exclusive 10%", "EXCLUSIVE", vat(10), 10000, 10000, 1000],
    ["exclusive 5% on an odd amount", "EXCLUSIVE", vat(5), 999, 999, 50],
    ["exclusive 0% (zero-rated class)", "EXCLUSIVE", vat(0), 10000, 10000, 0],
    ["exclusive 19% German VAT", "EXCLUSIVE", vat(19), 10000, 10000, 1900],
    ["exclusive Iranian 9% + 1%", "EXCLUSIVE", iran, 10000, 10000, 1000],
    ["exclusive Canadian GST+QST", "EXCLUSIVE", canada, 10000000, 10000000, 1547375],
    ["inclusive 22%", "INCLUSIVE", vat(22), 12200, 10000, 2200],
    ["inclusive 20%", "INCLUSIVE", vat(20), 12000, 10000, 2000],
    ["inclusive 10%", "INCLUSIVE", vat(10), 11000, 10000, 1000],
    ["inclusive Iranian 9% + 1%", "INCLUSIVE", iran, 11000, 10000, 1000],
    ["inclusive Canadian GST+QST", "INCLUSIVE", canada, 11547375, 10000000, 1547375],
    ["inclusive 0%", "INCLUSIVE", vat(0), 10000, 10000, 0],
    ["untaxed shop", "NONE", vat(22), 10000, 10000, 0],
    ["untaxed shop ignores components", "NONE", canada, 10000, 10000, 0],
  ];

  it.each(cases)("%s", (_name, behavior, components, amount, net, tax) => {
    const result = run({
      behavior,
      rates: { standard: components },
      lines: [{ id: "a", amountMinor: amount }],
    });
    expect(result.netMinor).toBe(net);
    expect(result.taxMinor).toBe(tax);
    expect(result.grossMinor).toBe(net + tax);
    assertInvariants(result);
  });
});

describe("invariants over random baskets", () => {
  it("never loses or invents a minor unit", () => {
    let seed = 1234567;
    const next = (max: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % max;
    };
    const rateSets = [vat(22), vat(19), iran, canada, vat(0)];
    const bases = ["proportional", "highest_rate", "own_class", "none"] as const;

    for (let i = 0; i < 400; i += 1) {
      const lineCount = 1 + next(4);
      const lines = Array.from({ length: lineCount }, (_, index) => ({
        id: `l${index}`,
        amountMinor: next(500000),
        ...(next(5) === 0 ? { exempt: true } : {}),
      }));
      const shippingAmount = next(4) === 0 ? 0 : next(20000);
      const basis = bases[next(bases.length)]!;
      const discount = next(3) === 0 ? next(50000) : 0;
      const treatment = next(2) === 0 ? "before_tax" : "after_tax";
      const behavior = (["INCLUSIVE", "EXCLUSIVE", "NONE"] as const)[next(3)]!;

      const result = computeTax({
        currency: EUR,
        behavior,
        rates: { standard: rateSets[next(rateSets.length)]! },
        defaultClassKey: "standard",
        lines,
        ...(shippingAmount > 0 ? { shipping: { amountMinor: shippingAmount, basis } } : {}),
        ...(discount > 0 ? { discounts: [{ amountMinor: discount }] } : {}),
        discountTreatment: treatment,
        rounding: { strategy: next(2) === 0 ? "per_line" : "per_order" },
      });

      const untaxed = shippingAmount > 0 && basis === "none" ? shippingAmount : 0;
      const afterTax = treatment === "after_tax" ? discount : 0;
      assertInvariants(result, untaxed, afterTax);
    }
  });
});
