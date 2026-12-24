import { describe, expect, it } from "vitest";
import {
  buildSalesReport,
  buildTaxReport,
  splitBySupply,
  type ReportOrder,
  type ReportSupplyShare,
} from "./report-aggregate.js";
import { UTC_GREGORIAN } from "./period.js";

const base: ReportOrder = {
  at: new Date("2026-03-15T10:00:00.000Z"),
  currency: "EUR",
  netMinor: 10000,
  taxMinor: 2200,
  grossMinor: 12200,
  jurisdiction: "IT",
  zoneKey: "it",
  bucket: "taxable",
  supplyKind: "PHYSICAL",
  customerGroupKey: "retail",
  components: [{ key: "vat", label: "VAT", percent: 22, amountMinor: 2200 }],
  refundedMinor: 0,
  refunds: [],
  undatedRefundedMinor: 0,
};

describe("buildTaxReport (T29.19)", () => {
  it("sums net/tax/gross per period×jurisdiction×bucket and splits components", () => {
    const r = buildTaxReport([base, { ...base }], "month", UTC_GREGORIAN);
    expect(r.groups).toHaveLength(1);
    expect(r.groups[0]).toMatchObject({
      period: "2026-03",
      jurisdiction: "IT",
      bucket: "taxable",
      netMinor: 20000,
      taxMinor: 4400,
      grossMinor: 24400,
      orders: 2,
    });
    expect(r.groups[0]!.components[0]).toMatchObject({ key: "vat", amountMinor: 4400 });
    expect(r.totals).toMatchObject({ netMinor: 20000, taxMinor: 4400, grossMinor: 24400 });
  });

  it("🔴 two currencies have a total each and none together", () => {
    const orders = [base, { ...base, currency: "USD", refundedMinor: 0 }];
    for (const report of [
      buildTaxReport(orders, "month", UTC_GREGORIAN),
      buildSalesReport(orders, "month", UTC_GREGORIAN),
    ]) {
      expect(report.totals).toEqual({
        currency: null,
        netMinor: null,
        taxMinor: null,
        grossMinor: null,
        refundedMinor: null,
        undatedRefundedMinor: null,
      });
      expect(report.totalsByCurrency.map((t) => [t.currency, t.grossMinor])).toEqual([
        ["EUR", 12200],
        ["USD", 12200],
      ]);
    }
    expect(buildTaxReport([], "month", UTC_GREGORIAN)).toMatchObject({
      totals: { currency: null, grossMinor: 0 },
      totalsByCurrency: [],
    });
  });

  it("keeps reverse-charge and export sales in their own tax-0 buckets", () => {
    const reverse: ReportOrder = {
      ...base,
      jurisdiction: "DE",
      bucket: "reverse_charge",
      taxMinor: 0,
      grossMinor: 10000,
      components: [],
    };
    const exportSale: ReportOrder = {
      ...base,
      jurisdiction: "US",
      bucket: "export",
      taxMinor: 0,
      grossMinor: 10000,
      components: [],
    };
    const r = buildTaxReport([base, reverse, exportSale], "month", UTC_GREGORIAN);
    const buckets = r.groups.map((g) => g.bucket).sort();
    expect(buckets).toEqual(["export", "reverse_charge", "taxable"]);
    // The taxable base is untouched by the zero-rated sales.
    expect(r.groups.find((g) => g.bucket === "taxable")!.taxMinor).toBe(2200);
  });

  it("attributes a refund to the period it was issued, not the sale period", () => {
    const refunded: ReportOrder = {
      ...base,
      at: new Date("2026-03-10T00:00:00.000Z"),
      refundedMinor: 5000,
      refunds: [{ at: new Date("2026-05-20T00:00:00.000Z"), amountMinor: 5000 }],
    };
    const r = buildTaxReport([refunded], "month", UTC_GREGORIAN);
    const march = r.groups.find((g) => g.period === "2026-03")!;
    const may = r.groups.find((g) => g.period === "2026-05")!;
    expect(march.grossMinor).toBe(12200);
    expect(march.refundedMinor).toBe(0);
    expect(may.refundedMinor).toBe(5000);
    expect(r.totals.refundedMinor).toBe(5000);
  });

  it("returns an empty, well-formed report for no orders", () => {
    expect(buildTaxReport([], "month", UTC_GREGORIAN)).toEqual({
      groups: [],
      totalsByCurrency: [],
      totals: {
        currency: null,
        netMinor: 0,
        taxMinor: 0,
        grossMinor: 0,
        refundedMinor: 0,
        undatedRefundedMinor: 0,
      },
    });
  });
});

describe("buildSalesReport (T29.19)", () => {
  it("groups by period×currency×group×kind and never converts currencies", () => {
    const usd: ReportOrder = { ...base, currency: "USD", customerGroupKey: "wholesale" };
    const r = buildSalesReport([base, usd], "month", UTC_GREGORIAN);
    expect(r.rows).toHaveLength(2);
    expect(r.rows.map((x) => x.currency).sort()).toEqual(["EUR", "USD"]);
    expect(r.rows.find((x) => x.currency === "EUR")).toMatchObject({
      customerGroup: "retail",
      supplyKind: "PHYSICAL",
      grossMinor: 12200,
    });
  });
});

describe("splitBySupply (#1316)", () => {
  // A €100.00 bag exported (no tax) and a €122.00 guide taxed in Italy at 22%.
  const mixed: ReportOrder = {
    ...base,
    orderRef: "o1",
    netMinor: 20000,
    taxMinor: 2200,
    grossMinor: 22200,
  };
  const shares: ReportSupplyShare[] = [
    {
      supplyKind: "PHYSICAL",
      jurisdiction: "US",
      zoneKey: "world",
      bucket: "export",
      netMinor: 10000,
      taxMinor: 0,
      grossMinor: 10000,
      components: [],
    },
    {
      supplyKind: "DIGITAL",
      jurisdiction: "IT",
      zoneKey: "it",
      bucket: "taxable",
      netMinor: 10000,
      taxMinor: 2200,
      grossMinor: 12200,
      components: [{ key: "vat", label: "VAT", percent: 22, amountMinor: 2200 }],
    },
  ];

  it("an order with no recorded shares is one row, as it always was", () => {
    expect(splitBySupply(base, [])).toEqual([base]);
    expect(splitBySupply(base, [shares[0]!])).toEqual([base]);
  });

  it("each supply's share lands in its own jurisdiction, bucket and supply kind", () => {
    const parts = splitBySupply(mixed, shares);
    expect(parts.map((part) => [part.supplyKind, part.jurisdiction, part.bucket])).toEqual([
      ["PHYSICAL", "US", "export"],
      ["DIGITAL", "IT", "taxable"],
    ]);

    const tax = buildTaxReport(parts, "month", UTC_GREGORIAN);
    expect(tax.totals).toMatchObject({ netMinor: 20000, taxMinor: 2200, grossMinor: 22200 });
    expect(tax.groups.find((group) => group.bucket === "export")).toMatchObject({
      jurisdiction: "US",
      netMinor: 10000,
      taxMinor: 0,
      orders: 1,
    });
    expect(tax.groups.find((group) => group.bucket === "taxable")).toMatchObject({
      jurisdiction: "IT",
      taxMinor: 2200,
      orders: 1,
    });

    const sales = buildSalesReport(parts, "month", UTC_GREGORIAN);
    expect(sales.rows.map((row) => [row.supplyKind, row.grossMinor])).toEqual([
      ["DIGITAL", 12200],
      ["PHYSICAL", 10000],
    ]);
  });

  it("two shares in one group are one order there, not two", () => {
    const parts = splitBySupply(mixed, [
      { ...shares[0]!, jurisdiction: "IT", zoneKey: "it", bucket: "taxable" },
      shares[1]!,
    ]);
    const tax = buildTaxReport(parts, "month", UTC_GREGORIAN);
    expect(tax.groups).toHaveLength(1);
    expect(tax.groups[0]).toMatchObject({ grossMinor: 22200, orders: 1 });
  });

  it("refunds are shared by what each supply was worth, to the last minor unit", () => {
    const refundAt = new Date("2026-04-02T00:00:00.000Z");
    const parts = splitBySupply(
      {
        ...mixed,
        refundedMinor: 1001,
        refunds: [{ at: refundAt, amountMinor: 1001 }],
        undatedRefundedMinor: 3,
      },
      shares,
    );
    expect(parts.map((part) => part.refunds[0]!.amountMinor)).toEqual([451, 550]);
    expect(parts.map((part) => part.refundedMinor)).toEqual([451, 550]);
    expect(parts.reduce((sum, part) => sum + part.undatedRefundedMinor, 0)).toBe(3);
  });

  it("shares that do not add up to the order are not believed", () => {
    // A document whose totals are not the order's (a partial invoice, say).
    expect(splitBySupply({ ...mixed, grossMinor: 22201 }, shares)).toEqual([
      { ...mixed, grossMinor: 22201 },
    ]);
  });
});
