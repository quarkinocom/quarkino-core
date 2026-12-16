import { describe, expect, it } from "vitest";
import { allocateRefund, computeOrderMoney } from "./order-money.js";
import type { TaxContext } from "../commerce/tax/tax-context.service.js";
import type { ShippingTaxBasis } from "../commerce/tax/compute.js";
import type { TaxBehavior } from "../commerce/tax/types.js";

/**
 * Order money (M29 T29.14). The 22% and the `shippingVatInclusive` boolean are
 * gone: shipping is a taxable unit with its own configured basis, and the rate
 * comes from the destination. The first cases assert the numbers the pre-M29
 * code produced, from configuration.
 */

const EUR = { code: "EUR", minorUnit: 2, symbol: "€", symbolPosition: "BEFORE" as const };
const JPY = { code: "JPY", minorUnit: 0, symbol: "¥", symbolPosition: "BEFORE" as const };

function taxCtx(over: {
  behavior?: TaxBehavior;
  percent?: number;
  shippingBasis?: ShippingTaxBasis;
  zeroRated?: { reason: string; backOutInclusivePrice?: boolean } | null;
  rates?: TaxContext["rates"];
}): TaxContext {
  const percent = over.percent ?? 22;
  return {
    behavior: over.behavior ?? "INCLUSIVE",
    rounding: "per_line",
    discountTreatment: "before_tax",
    shippingBasis: over.shippingBasis ?? "proportional",
    defaultClassKey: undefined,
    rates: over.rates ?? { default: [{ key: "vat", label: "VAT", percent }] },
    treatment: { zeroRated: over.zeroRated ?? null },
  } as unknown as TaxContext;
}

const goods = (amountMinor: number, id = "l1") => ({ id, amountMinor });

describe("AC1 — the same numbers as before, now from configuration", () => {
  it("backs 22% out of the whole payable total when shipping rides with the goods", () => {
    const m = computeOrderMoney({
      currency: EUR,
      lines: [goods(120000)],
      discountMinor: 0,
      shippingMinor: 3000,
      taxContext: taxCtx({}),
    });
    expect(m).toMatchObject({ subtotalMinor: 120000, shippingMinor: 3000, totalMinor: 123000 });
    expect(m.netMinor).toBe(100820); // round(123000 / 1.22)
    expect(m.taxMinor).toBe(22180);
    expect(m.netMinor + m.taxMinor).toBe(m.totalMinor);
  });

  it("AC6 — untaxed shipping sits outside the split", () => {
    const m = computeOrderMoney({
      currency: EUR,
      lines: [goods(120000)],
      discountMinor: 0,
      shippingMinor: 3000,
      taxContext: taxCtx({ shippingBasis: "none" }),
    });
    expect(m.totalMinor).toBe(123000);
    expect(m.netMinor + m.taxMinor).toBe(m.totalMinor - m.shippingMinor + 0);
    // Stated the way the AC does: net + tax == total − shipping.
    expect(m.netMinor + m.taxMinor).toBe(123000 - 3000);
    expect(m.taxMinor).toBe(21639); // 22% backed out of the GOODS only
  });

  it("takes the discount off the goods before the tax base", () => {
    const m = computeOrderMoney({
      currency: EUR,
      lines: [goods(120000)],
      discountMinor: 20000,
      shippingMinor: 0,
      taxContext: taxCtx({}),
    });
    expect(m).toMatchObject({ discountMinor: 20000, totalMinor: 100000, netMinor: 81967 });
    expect(m.taxMinor).toBe(18033);
  });

  it("clamps a discount to the goods it is discounting", () => {
    const m = computeOrderMoney({
      currency: EUR,
      lines: [goods(50000)],
      discountMinor: 999999,
      shippingMinor: 0,
      taxContext: taxCtx({}),
    });
    expect(m).toMatchObject({ discountMinor: 50000, totalMinor: 0 });
  });

  it("regression — an UNTAXED basket does not pay for its shipping twice", () => {
    // The proportional basis folds shipping into the lines; a standalone unit
    // was also being produced when nothing was taxable, doubling the fee.
    const m = computeOrderMoney({
      currency: EUR,
      lines: [goods(200000)],
      discountMinor: 0,
      shippingMinor: 6000,
      taxContext: taxCtx({ rates: {} }),
    });
    expect(m.totalMinor).toBe(206000);
  });
});

describe("the modes", () => {
  it("EXCLUSIVE adds the tax on top of goods AND shipping", () => {
    const m = computeOrderMoney({
      currency: EUR,
      lines: [goods(100000)],
      discountMinor: 0,
      shippingMinor: 10000,
      taxContext: taxCtx({ behavior: "EXCLUSIVE" }),
    });
    expect(m.netMinor).toBe(110000);
    expect(m.taxMinor).toBe(24200);
    expect(m.totalMinor).toBe(134200);
  });

  it("NONE charges no tax and no context means the same", () => {
    for (const ctx of [taxCtx({ behavior: "NONE" }), null]) {
      const m = computeOrderMoney({
        currency: EUR,
        lines: [goods(100000)],
        discountMinor: 0,
        shippingMinor: 5000,
        taxContext: ctx,
      });
      expect(m).toMatchObject({ totalMinor: 105000, netMinor: 105000, taxMinor: 0 });
      expect(m.breakdown).toEqual([]);
    }
  });

  it("a reverse-charged inclusive price is taken back OUT of the total", () => {
    const m = computeOrderMoney({
      currency: EUR,
      lines: [goods(122000)],
      discountMinor: 0,
      shippingMinor: 0,
      taxContext: taxCtx({ zeroRated: { reason: "reverse_charge" } }),
    });
    expect(m).toMatchObject({ totalMinor: 100000, taxMinor: 0, zeroRatedReason: "reverse_charge" });
  });

  it("AC4 — a 0-decimal currency keeps whole units", () => {
    const m = computeOrderMoney({
      currency: JPY,
      lines: [goods(192000)],
      discountMinor: 0,
      shippingMinor: 800,
      taxContext: taxCtx({ percent: 10 }),
    });
    expect(m.totalMinor).toBe(192800);
    expect(Number.isInteger(m.netMinor)).toBe(true);
    expect(m.netMinor + m.taxMinor).toBe(m.totalMinor);
  });
});

describe("the per-line split", () => {
  it("gives every line its own net and tax, summing to the order", () => {
    const m = computeOrderMoney({
      currency: EUR,
      lines: [goods(120000, "a"), goods(37777, "b")],
      discountMinor: 0,
      shippingMinor: 0,
      taxContext: taxCtx({}),
    });
    expect(m.lines).toHaveLength(2);
    expect(m.lines.reduce((sum, line) => sum + line.netMinor, 0)).toBe(m.netMinor);
    expect(m.lines.reduce((sum, line) => sum + line.taxMinor, 0)).toBe(m.taxMinor);
    for (const line of m.lines) expect(line.netMinor + line.taxMinor).toBe(line.grossMinor);
  });

  it("names each tax component and sums back to the tax total", () => {
    const m = computeOrderMoney({
      currency: EUR,
      lines: [goods(100000)],
      discountMinor: 0,
      shippingMinor: 0,
      taxContext: taxCtx({
        behavior: "EXCLUSIVE",
        rates: {
          default: [
            { key: "gst", label: "GST", percent: 5 },
            { key: "qst", label: "QST", percent: 9.975, compound: true },
          ],
        },
      }),
    });
    expect(m.breakdown.map((c) => c.key)).toEqual(["gst", "qst"]);
    expect(m.breakdown.reduce((sum, c) => sum + c.amountMinor, 0)).toBe(m.taxMinor);
  });
});

describe("AC3 — a MIXED basket is taxed under two place-of-supply rules at once", () => {
  // The handbag is supplied where it is DELIVERED (IT, 22%); the downloadable
  // guide is supplied where the CUSTOMER is (FR, 20%). Both in one order.
  const IT = taxCtx({ behavior: "EXCLUSIVE", percent: 22 });
  const FR = taxCtx({
    behavior: "EXCLUSIVE",
    rates: { default: [{ key: "tva", label: "TVA", percent: 20 }] },
  });

  const mixed = (over: Partial<Parameters<typeof computeOrderMoney>[0]> = {}) =>
    computeOrderMoney({
      currency: EUR,
      lines: [
        { id: "bag", amountMinor: 100000, supplyKind: "PHYSICAL" },
        { id: "guide", amountMinor: 50000, supplyKind: "DIGITAL" },
      ],
      discountMinor: 0,
      shippingMinor: 0,
      taxContext: IT,
      taxContexts: { DIGITAL: FR },
      ...over,
    });

  it("charges each line its OWN rate", () => {
    const m = mixed();
    const bag = m.lines.find((line) => line.id === "bag")!;
    const guide = m.lines.find((line) => line.id === "guide")!;
    expect(bag.taxMinor).toBe(22000); // 22% of €1000
    expect(guide.taxMinor).toBe(10000); // 20% of €500
    expect(m.taxMinor).toBe(32000);
    expect(m.totalMinor).toBe(182000);
  });

  it("prints the two jurisdictions as two invoice lines, never one average", () => {
    const m = mixed();
    expect(m.breakdown).toEqual([
      expect.objectContaining({ key: "vat", percent: 22, amountMinor: 22000 }),
      expect.objectContaining({ key: "tva", percent: 20, amountMinor: 10000 }),
    ]);
    expect(m.breakdown.reduce((sum, c) => sum + c.amountMinor, 0)).toBe(m.taxMinor);
  });

  it("gives the shipping fee ENTIRELY to the group that actually ships (AC2)", () => {
    const m = mixed({ shippingMinor: 10000 });
    // €100 of shipping goes to the PHYSICAL group and is taxed with it, so the
    // Italian component is 22% of (1000 + 100) while the French one is
    // untouched: the file carries none of the courier and none of its tax.
    expect(m.breakdown).toEqual([
      expect.objectContaining({ key: "vat", amountMinor: 24200 }),
      expect.objectContaining({ key: "tva", amountMinor: 10000 }),
    ]);
    expect(m).toMatchObject({ shippingMinor: 10000, taxMinor: 34200, totalMinor: 194200 });

    // The shipping fee is a charge, not a line, so it does not land on either
    // GOODS line — those still report only what they are worth (T29.14).
    const guide = m.lines.find((line) => line.id === "guide")!;
    expect(guide.taxMinor).toBe(10000);
    expect(m.lines.find((line) => line.id === "bag")!.taxMinor).toBe(22000);
  });

  it("splits a discount across the groups in proportion to what each is worth", () => {
    // €300 off a 1000/500 basket ⇒ 200 off the bag, 100 off the guide.
    const m = mixed({ discountMinor: 30000 });
    const bag = m.lines.find((line) => line.id === "bag")!;
    const guide = m.lines.find((line) => line.id === "guide")!;
    expect(bag.netMinor).toBe(80000);
    expect(guide.netMinor).toBe(40000);
    expect(m.netMinor).toBe(120000);
    expect(m.taxMinor).toBe(17600 + 8000);
    expect(m.discountMinor).toBe(30000);
  });

  it("loses no minor unit when the discount does not divide evenly", () => {
    for (let discount = 1; discount <= 150000; discount += 997) {
      const m = mixed({ discountMinor: discount });
      expect(m.lines.reduce((sum, line) => sum + line.netMinor, 0)).toBe(m.netMinor);
      expect(m.lines.reduce((sum, line) => sum + line.taxMinor, 0)).toBe(m.taxMinor);
      expect(m.netMinor + m.taxMinor).toBe(m.totalMinor);
    }
  });

  it("returns the lines in the CALLER's order, not the grouping's", () => {
    const m = computeOrderMoney({
      currency: EUR,
      lines: [
        { id: "guide", amountMinor: 50000, supplyKind: "DIGITAL" },
        { id: "bag", amountMinor: 100000, supplyKind: "PHYSICAL" },
        { id: "second-guide", amountMinor: 20000, supplyKind: "DIGITAL" },
      ],
      discountMinor: 0,
      shippingMinor: 0,
      taxContext: IT,
      taxContexts: { DIGITAL: FR },
    });
    expect(m.lines.map((line) => line.id)).toEqual(["guide", "bag", "second-guide"]);
  });

  it("takes the SINGLE-context path when the kinds share a context", () => {
    // The guarantee that T29.14's 16 cases still hold: mixing kinds is not
    // enough to change the computation — only mixing CONTEXTS is.
    const grouped = computeOrderMoney({
      currency: EUR,
      lines: [
        { id: "a", amountMinor: 100000, supplyKind: "PHYSICAL" },
        { id: "b", amountMinor: 50000, supplyKind: "DIGITAL" },
      ],
      discountMinor: 0,
      shippingMinor: 0,
      taxContext: IT,
    });
    const flat = computeOrderMoney({
      currency: EUR,
      lines: [goods(100000, "a"), goods(50000, "b")],
      discountMinor: 0,
      shippingMinor: 0,
      taxContext: IT,
    });
    expect(grouped).toEqual(flat);
  });

  it("an all-digital order pays only the customer-location rate and no shipping", () => {
    const m = computeOrderMoney({
      currency: EUR,
      lines: [{ id: "guide", amountMinor: 50000, supplyKind: "DIGITAL" }],
      discountMinor: 0,
      shippingMinor: 0,
      taxContext: IT,
      taxContexts: { DIGITAL: FR },
    });
    expect(m).toMatchObject({ shippingMinor: 0, taxMinor: 10000, totalMinor: 60000 });
    expect(m.breakdown.map((c) => c.key)).toEqual(["tva"]);
  });
});

describe("AC5 — a refund takes back its proportional share of the tax", () => {
  const order = {
    currency: EUR,
    totalMinor: 122000,
    taxMinor: 22000,
    refundedMinor: 0,
    breakdown: [
      { key: "gst", label: "GST", percent: 5, amountMinor: 5000 },
      { key: "qst", label: "QST", percent: 9.975, amountMinor: 17000 },
    ],
  };

  it("returns everything by default", () => {
    const refund = allocateRefund(order, order.totalMinor);
    expect(refund).toMatchObject({ amountMinor: 122000, taxMinor: 22000, netMinor: 100000 });
    expect(refund.breakdown.reduce((sum, c) => sum + c.amountMinor, 0)).toBe(22000);
  });

  it("splits a partial refund proportionally", () => {
    const refund = allocateRefund(order, 61000);
    expect(refund).toMatchObject({ amountMinor: 61000, taxMinor: 11000, netMinor: 50000 });
    // The components still sum exactly — no minor unit is stranded.
    expect(refund.breakdown.reduce((sum, c) => sum + c.amountMinor, 0)).toBe(11000);
  });

  it("never sends back more than is left", () => {
    const partly = { ...order, refundedMinor: 100000 };
    expect(allocateRefund(partly, 999999).amountMinor).toBe(22000);
    expect(allocateRefund({ ...order, refundedMinor: order.totalMinor }, 1).amountMinor).toBe(0);
  });

  it("loses no minor unit across a sweep of partial amounts", () => {
    for (let amount = 1; amount <= 122000; amount += 977) {
      const refund = allocateRefund(order, amount);
      expect(refund.netMinor + refund.taxMinor).toBe(refund.amountMinor);
      expect(refund.breakdown.reduce((sum, c) => sum + c.amountMinor, 0)).toBe(refund.taxMinor);
    }
  });

  it("handles an untaxed order without inventing tax", () => {
    const untaxed = { ...order, taxMinor: 0, breakdown: [] };
    expect(allocateRefund(untaxed, 50000)).toMatchObject({ taxMinor: 0, netMinor: 50000 });
  });
});

describe("B2 — every figure an order stores fits its 32-bit column", () => {
  const CEILING = 2_147_483_647;
  const refused = (run: () => unknown) => {
    try {
      run();
    } catch (error) {
      return error as { statusCode?: number; messageKey?: string };
    }
    return undefined;
  };

  it("takes a total that is exactly the ceiling", () => {
    const m = computeOrderMoney({
      currency: EUR,
      lines: [goods(CEILING - 3000)],
      discountMinor: 0,
      shippingMinor: 3000,
    });
    expect(m.totalMinor).toBe(CEILING);
  });

  it("refuses a total the shipping alone pushes one past it", () => {
    const error = refused(() =>
      computeOrderMoney({
        currency: EUR,
        lines: [goods(CEILING - 2999)],
        discountMinor: 0,
        shippingMinor: 3000,
      }),
    );
    expect(error?.statusCode).toBe(422);
    expect(error?.messageKey).toBe("money.amount_too_large");
  });

  it("refuses a total the tax on top pushes past it, while the subtotal fits", () => {
    const error = refused(() =>
      computeOrderMoney({
        currency: EUR,
        lines: [goods(2_000_000_000)],
        discountMinor: 0,
        shippingMinor: 0,
        taxContext: taxCtx({ behavior: "EXCLUSIVE", percent: 22 }),
      }),
    );
    expect(error?.statusCode).toBe(422);
    expect(error?.messageKey).toBe("money.amount_too_large");
  });

  it("refuses the same when the lines are of several supply kinds", () => {
    const error = refused(() =>
      computeOrderMoney({
        currency: EUR,
        lines: [
          { ...goods(1_500_000_000, "a"), supplyKind: "PHYSICAL" as const },
          { ...goods(1_500_000_000, "b"), supplyKind: "SERVICE" as const },
        ],
        discountMinor: 0,
        shippingMinor: 0,
        taxContexts: {
          PHYSICAL: taxCtx({ behavior: "EXCLUSIVE" }),
          SERVICE: taxCtx({ behavior: "NONE" }),
        },
      }),
    );
    expect(error?.statusCode).toBe(422);
  });
});
