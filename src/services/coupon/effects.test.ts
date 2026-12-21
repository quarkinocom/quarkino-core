import { describe, expect, it } from "vitest";
import { evaluateCoupon } from "./engine.js";
import type { CouponContext, CouponLine, CouponRule } from "./types.js";

function line(over: Partial<CouponLine> = {}): CouponLine {
  return {
    productId: over.productId ?? "p1",
    unitPriceCents: over.unitPriceCents ?? 100000,
    quantity: over.quantity ?? 1,
    brandId: over.brandId ?? null,
    collectionIds: over.collectionIds ?? [],
  };
}

function ctx(over: Partial<CouponContext> = {}): CouponContext {
  const lines = over.lines ?? [line()];
  return {
    now: over.now ?? new Date("2026-08-09T12:00:00Z"),
    currency: "EUR",
    destinationCountry: null,
    destinationDivisionPath: null,
    lines,
    subtotalCents: over.subtotalCents ?? lines.reduce((s, l) => s + l.unitPriceCents, 0),
    customer: null,
    hasPriorOrders: false,
    couponGlobalRedemptions: 0,
    couponCustomerRedemptions: 0,
    rulebookRedemptions: null,
    rulebookCustomerRedemptions: null,
    inAudience: null,
  };
}

const coupon = (rules: CouponRule[]) => ({ isActive: true, rules });
const evalDiscount = (rules: CouponRule[], c: CouponContext) => evaluateCoupon(coupon(rules), c);

describe("coupon engine — effects (T5.5)", () => {
  const at = (cents: number) => ctx({ lines: [line({ unitPriceCents: cents })] });

  it("PERCENTAGE discounts the eligible subtotal", () => {
    const r = evalDiscount([{ type: "PERCENTAGE", config: { percent: 10 } }], at(120000));
    expect(r.discountCents).toBe(12000);
  });

  it("FIXED subtracts a flat amount, clamped to the subtotal (never below 0)", () => {
    expect(
      evalDiscount([{ type: "FIXED", config: { cents: 5000 } }], at(120000)).discountCents,
    ).toBe(5000);
    // A fixed amount larger than the cart clamps to the subtotal.
    expect(
      evalDiscount([{ type: "FIXED", config: { cents: 999999 } }], at(50000)).discountCents,
    ).toBe(50000);
  });

  it("stacks PERCENTAGE + FIXED (summed), then applies CAP", () => {
    const rules = [
      { type: "PERCENTAGE", config: { percent: 10 } }, // 12000
      { type: "FIXED", config: { cents: 5000 } }, // +5000 = 17000
      { type: "CAP", config: { maxCents: 15000 } }, // capped to 15000
    ];
    expect(evalDiscount(rules, ctx({ subtotalCents: 120000 })).discountCents).toBe(15000);
  });

  it("PERCENTAGE only applies to SCOPE-eligible lines", () => {
    const rules = [
      { type: "SCOPE", config: { includeBrands: ["house"] } },
      { type: "PERCENTAGE", config: { percent: 50 } },
    ];
    const lines = [
      line({ productId: "a", brandId: "house", unitPriceCents: 100000 }),
      line({ productId: "b", brandId: "second", unitPriceCents: 200000 }),
    ];
    // 50% of only the house line (100000) = 50000.
    expect(evalDiscount(rules, ctx({ lines })).discountCents).toBe(50000);
  });

  it("FREE_SHIPPING sets the flag with no cash discount", () => {
    const r = evalDiscount([{ type: "FREE_SHIPPING", config: {} }], ctx());
    expect(r.freeShipping).toBe(true);
    expect(r.discountCents).toBe(0);
  });

  it("TIERED picks the highest reached tier by cart subtotal", () => {
    const rules = [
      {
        type: "TIERED",
        config: {
          tiers: [
            { minCents: 100000, percent: 5 },
            { minCents: 300000, percent: 15 },
          ],
        },
      },
    ];
    const at = (cents: number) => ctx({ lines: [line({ unitPriceCents: cents })] });
    expect(evalDiscount(rules, at(150000)).discountCents).toBe(7500); // 5%
    expect(evalDiscount(rules, at(400000)).discountCents).toBe(60000); // 15%
    expect(evalDiscount(rules, at(50000)).discountCents).toBe(0); // below any tier
  });

  it("BUY_X_GET_Y discounts the cheapest item in each complete group", () => {
    const lines = [
      line({ productId: "a", unitPriceCents: 100000 }),
      line({ productId: "b", unitPriceCents: 300000 }),
      line({ productId: "c", unitPriceCents: 200000 }),
    ];
    // buy 2 get 1 free: 3 items = one group → cheapest (100000) is 100% off.
    const rules = [{ type: "BUY_X_GET_Y", config: { buy: 2, get: 1, discountPercent: 100 } }];
    expect(evalDiscount(rules, ctx({ lines })).discountCents).toBe(100000);
  });

  it("🔴 F-138: BUY_X_GET_Y counts pieces, so three of one thing are a group", () => {
    const rules = [{ type: "BUY_X_GET_Y", config: { buy: 2, get: 1, discountPercent: 100 } }];
    const three = [line({ unitPriceCents: 300000, quantity: 3 })];
    expect(evalDiscount(rules, ctx({ lines: three })).discountCents).toBe(100000);
    // The cheapest PIECE goes free, not the cheapest line: 5 at 100 and one at 200.
    const mixed = [
      line({ productId: "a", unitPriceCents: 50000, quantity: 5 }),
      line({ productId: "b", unitPriceCents: 20000 }),
    ];
    expect(evalDiscount(rules, ctx({ lines: mixed })).discountCents).toBe(20000);
  });

  it("GIFT_WITH_PURCHASE yields the gift id above the threshold only", () => {
    const rules = [
      { type: "GIFT_WITH_PURCHASE", config: { giftProductId: "gift-1", minCents: 200000 } },
    ];
    expect(evalDiscount(rules, ctx({ subtotalCents: 100000 })).giftProductIds).toEqual([]);
    expect(evalDiscount(rules, ctx({ subtotalCents: 250000 })).giftProductIds).toEqual(["gift-1"]);
  });
});
