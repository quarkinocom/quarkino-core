import { describe, expect, it } from "vitest";
import { computeCartMoney, type ComputeCartMoneyInput } from "./cart-money.js";
import type { TaxContext } from "../commerce/tax/tax-context.service.js";
import type { TaxBehavior } from "../commerce/tax/types.js";
import type { ZeroRating } from "../commerce/tax/compute.js";

/**
 * Cart money (M29 T29.12). The 22% that used to be a constant in this file is
 * now a rate handed in through a tax context — so the first three cases below
 * assert the SAME numbers the pre-M29 cart produced, from configuration.
 */

const EUR = { code: "EUR", minorUnit: 2, symbol: "€", symbolPosition: "BEFORE" as const };
const JPY = { code: "JPY", minorUnit: 0, symbol: "¥", symbolPosition: "BEFORE" as const };

/** Only what `computeCartMoney` reads — the rest of the context is irrelevant. */
function taxCtx(over: {
  behavior?: TaxBehavior;
  percent?: number;
  discountTreatment?: "before_tax" | "after_tax";
  zeroRated?: ZeroRating | null;
  rates?: TaxContext["rates"];
}): TaxContext {
  const percent = over.percent ?? 22;
  return {
    behavior: over.behavior ?? "INCLUSIVE",
    rounding: "per_line",
    discountTreatment: over.discountTreatment ?? "before_tax",
    shippingBasis: "proportional",
    defaultClassKey: undefined,
    rates: over.rates ?? { default: [{ key: "vat", label: "VAT", percent }] },
    treatment: { zeroRated: over.zeroRated ?? null },
  } as unknown as TaxContext;
}

const money = (input: Partial<ComputeCartMoneyInput> & { lines: ComputeCartMoneyInput["lines"] }) =>
  computeCartMoney({ currency: EUR, taxContext: taxCtx({}), ...input });

const line = (amountMinor: number, id = "l1") => ({ id, amountMinor });

describe("AC1 — the same numbers as before, now from configuration", () => {
  it("backs 22% out of a single €1,200 piece", () => {
    const m = money({ lines: [line(120000)] });
    expect(m).toMatchObject({
      subtotalMinor: 120000,
      discountMinor: 0,
      totalMinor: 120000,
      netMinor: 98361,
    });
    expect(m.tax?.totalMinor).toBe(21639);
  });

  it("backs tax out of the DISCOUNTED total, not the subtotal", () => {
    const m = money({ lines: [line(120000)], discounts: [{ amountMinor: 20000 }] });
    expect(m.totalMinor).toBe(100000);
    expect(m.netMinor).toBe(81967);
    expect(m.tax?.totalMinor).toBe(18033);
  });

  it("clamps the discount to the cart's value — never a negative total", () => {
    const m = money({ lines: [line(50000)], discounts: [{ amountMinor: 999999 }] });
    expect(m).toMatchObject({ discountMinor: 50000, totalMinor: 0, netMinor: 0 });
    // Nothing to tax, so no tax block — not a zero one.
    expect(m.tax).toBeNull();
  });

  it("is zero for an empty cart, and sums several lines", () => {
    expect(money({ lines: [] })).toMatchObject({ subtotalMinor: 0, totalMinor: 0, netMinor: 0 });
    const m = money({ lines: [line(320000, "a"), line(240000, "b")] });
    expect(m.subtotalMinor).toBe(560000);
  });

  it("carries the gift flag", () => {
    expect(money({ lines: [line(1000)], giftPackaging: true }).giftPackaging).toBe(true);
  });
});

describe("the currency object", () => {
  it("states the code, its minor unit and how to print it", () => {
    expect(money({ lines: [line(1000)] }).currency).toEqual({
      code: "EUR",
      minorUnit: 2,
      symbol: "€",
      symbolPosition: "BEFORE",
    });
  });

  it("falls back to the code when a currency carries no symbol", () => {
    const m = computeCartMoney({
      currency: { code: "XXX", minorUnit: 2 },
      lines: [line(1000)],
      taxContext: null,
    });
    expect(m.currency).toMatchObject({ symbol: "XXX", symbolPosition: "BEFORE" });
  });
});

describe("AC2 — NONE produces no tax block at all", () => {
  it("is null when the shop charges no tax", () => {
    const m = computeCartMoney({
      currency: EUR,
      lines: [line(120000)],
      taxContext: taxCtx({ behavior: "NONE" }),
    });
    expect(m.tax).toBeNull();
    expect(m).toMatchObject({ totalMinor: 120000, netMinor: 120000 });
  });

  it("is null when there is no tax context at all", () => {
    expect(
      computeCartMoney({ currency: EUR, lines: [line(500)], taxContext: null }).tax,
    ).toBeNull();
  });
});

describe("AC6 — net + tax == total, in every mode", () => {
  const modes: { name: string; ctx: TaxContext }[] = [
    { name: "inclusive", ctx: taxCtx({ behavior: "INCLUSIVE" }) },
    { name: "exclusive", ctx: taxCtx({ behavior: "EXCLUSIVE" }) },
    {
      name: "inclusive, discount after tax",
      ctx: taxCtx({ behavior: "INCLUSIVE", discountTreatment: "after_tax" }),
    },
    {
      name: "exclusive, discount after tax",
      ctx: taxCtx({ behavior: "EXCLUSIVE", discountTreatment: "after_tax" }),
    },
  ];

  for (const mode of modes) {
    it(`holds for ${mode.name}, with and without a discount`, () => {
      for (const discount of [0, 1, 7333, 20000]) {
        const m = computeCartMoney({
          currency: EUR,
          lines: [line(120000, "a"), line(37777, "b")],
          discounts: discount > 0 ? [{ amountMinor: discount }] : [],
          taxContext: mode.ctx,
        });
        expect(m.netMinor + (m.tax?.totalMinor ?? 0)).toBe(m.totalMinor);
      }
    });
  }

  it("holds across a sweep of amounts", () => {
    for (let amount = 0; amount <= 300000; amount += 1371) {
      const m = money({ lines: [line(amount)] });
      expect(m.netMinor + (m.tax?.totalMinor ?? 0)).toBe(m.totalMinor);
    }
  });
});

describe("exclusive pricing", () => {
  it("adds the tax on top rather than taking it out", () => {
    const m = computeCartMoney({
      currency: EUR,
      lines: [line(100000)],
      taxContext: taxCtx({ behavior: "EXCLUSIVE" }),
    });
    expect(m).toMatchObject({ subtotalMinor: 100000, netMinor: 100000, totalMinor: 122000 });
    expect(m.tax?.totalMinor).toBe(22000);
  });
});

describe("AC7 — a currency with no decimals", () => {
  it("keeps whole units end to end, with no ×100 anywhere", () => {
    const m = computeCartMoney({
      currency: JPY,
      lines: [line(192000)], // ¥192,000 — not ¥1,920.00
      taxContext: taxCtx({ percent: 10 }),
    });
    expect(m.currency.minorUnit).toBe(0);
    expect(m).toMatchObject({ subtotalMinor: 192000, totalMinor: 192000, netMinor: 174545 });
    expect(m.tax?.totalMinor).toBe(17455);
    expect(Number.isInteger(m.netMinor)).toBe(true);
  });
});

describe("zero-rated sales", () => {
  it("takes the tax back OUT of an inclusive price, so the buyer pays less", () => {
    const m = computeCartMoney({
      currency: EUR,
      lines: [line(122000)],
      taxContext: taxCtx({ zeroRated: { reason: "reverse_charge" } }),
    });
    expect(m).toMatchObject({ subtotalMinor: 122000, totalMinor: 100000, netMinor: 100000 });
    expect(m.tax).toMatchObject({ totalMinor: 0, zeroRatedReason: "reverse_charge" });
  });

  it("keeps the gross when the shop opted out of backing it out", () => {
    const m = computeCartMoney({
      currency: EUR,
      lines: [line(122000)],
      taxContext: taxCtx({
        zeroRated: { reason: "export", backOutInclusivePrice: false },
      }),
    });
    expect(m.totalMinor).toBe(122000);
  });
});

describe("the breakdown", () => {
  it("names each component and sums back to the tax total", () => {
    const m = computeCartMoney({
      currency: EUR,
      lines: [line(100000)],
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
    expect(m.tax?.breakdown.map((c) => c.key)).toEqual(["gst", "qst"]);
    expect(m.tax?.breakdown.reduce((sum, c) => sum + c.amountMinor, 0)).toBe(m.tax?.totalMinor);
    // 5% then 9.975% ON TOP of it — 15.47375%, not 14.975%.
    expect(m.tax?.totalMinor).toBe(15474);
  });

  it("omits the block entirely rather than printing a zero tax", () => {
    expect(money({ lines: [line(0)] }).tax).toBeNull();
  });

  it("omits it when the destination has no configured rate, and charges nothing", () => {
    const m = computeCartMoney({
      currency: EUR,
      lines: [line(100000)],
      taxContext: taxCtx({ rates: { default: [] } }),
    });
    expect(m.tax).toBeNull();
    expect(m.totalMinor).toBe(100000);
  });
});

describe("cart-level charges", () => {
  it("are taxed on the same basis as the goods and sit inside the total", () => {
    const m = computeCartMoney({
      currency: EUR,
      lines: [line(100000)],
      charges: [{ kind: "gift_packaging", id: "gift", amountMinor: 2000 }],
      taxContext: taxCtx({ behavior: "EXCLUSIVE" }),
      giftPackaging: true,
    });
    expect(m).toMatchObject({ subtotalMinor: 100000, chargesMinor: 2000, netMinor: 102000 });
    expect(m.tax?.totalMinor).toBe(22440); // 22% of 102,000
    expect(m.totalMinor).toBe(124440);
  });

  it("lets a discount reach a charge, and still never goes below zero", () => {
    const m = computeCartMoney({
      currency: EUR,
      lines: [line(1000)],
      charges: [{ kind: "gift_packaging", id: "gift", amountMinor: 500 }],
      discounts: [{ amountMinor: 99999 }],
      taxContext: taxCtx({}),
    });
    expect(m).toMatchObject({ discountMinor: 1500, totalMinor: 0 });
  });
});

describe("exempt lines", () => {
  it("count towards net but carry no tax, and are reported", () => {
    const m = computeCartMoney({
      currency: EUR,
      lines: [line(100000, "taxed"), { id: "book", amountMinor: 50000, exempt: true }],
      taxContext: taxCtx({ behavior: "EXCLUSIVE" }),
    });
    expect(m.tax).toMatchObject({ totalMinor: 22000, exemptAmountMinor: 50000 });
    expect(m.totalMinor).toBe(172000);
  });
});
