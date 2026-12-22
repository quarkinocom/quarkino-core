import { describe, expect, it } from "vitest";
import { evaluateCoupon } from "./engine.js";
import { addTestCouponRule, removeTestCouponRule, validateCouponRules } from "./registry.js";
import type { CouponContext, CouponCustomer, CouponLine, CouponRule } from "./types.js";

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
    currency: over.currency ?? "EUR",
    destinationCountry: over.destinationCountry ?? null,
    destinationDivisionPath: over.destinationDivisionPath ?? null,
    lines,
    subtotalCents: over.subtotalCents ?? lines.reduce((s, l) => s + l.unitPriceCents, 0),
    customer: over.customer ?? null,
    hasPriorOrders: over.hasPriorOrders ?? false,
    couponGlobalRedemptions: over.couponGlobalRedemptions ?? 0,
    couponCustomerRedemptions: over.couponCustomerRedemptions ?? 0,
    // null, not 0: a campaign-wide count that was never taken is exactly what
    // these fixtures represent, and a rule reading it must refuse rather than
    // read "nobody has redeemed" (M55 T55.4d).
    rulebookRedemptions: over.rulebookRedemptions ?? null,
    rulebookCustomerRedemptions: over.rulebookCustomerRedemptions ?? null,
    inAudience: over.inAudience ?? null,
  };
}

const customer: CouponCustomer = { id: "u1", isVip: false, tags: [] };
const coupon = (rules: CouponRule[], isActive = true) => ({ isActive, rules });

describe("coupon engine — gates (T5.4)", () => {
  it("an active coupon with no rules is eligible (0 discount until effects exist)", () => {
    const r = evaluateCoupon(coupon([]), ctx());
    expect(r).toMatchObject({ eligible: true, discountCents: 0, freeShipping: false });
  });

  it("an inactive coupon is never eligible", () => {
    expect(evaluateCoupon(coupon([], false), ctx()).eligible).toBe(false);
  });

  it("MIN_TOTAL gates below the threshold", () => {
    const rules = [{ type: "MIN_TOTAL", config: { cents: 200000 } }];
    expect(evaluateCoupon(coupon(rules), ctx({ subtotalCents: 100000 })).eligible).toBe(false);
    expect(evaluateCoupon(coupon(rules), ctx({ subtotalCents: 250000 })).eligible).toBe(true);
  });

  it("MIN_ITEMS gates on line count", () => {
    const rules = [{ type: "MIN_ITEMS", config: { count: 2 } }];
    expect(evaluateCoupon(coupon(rules), ctx({ lines: [line()] })).eligible).toBe(false);
    expect(
      evaluateCoupon(coupon(rules), ctx({ lines: [line(), line({ productId: "p2" })] })).eligible,
    ).toBe(true);
  });

  it("🔴 F-138: MIN_ITEMS counts pieces, so two of one thing are two items", () => {
    const rules = [{ type: "MIN_ITEMS", config: { count: 2 } }];
    const two = ctx({ lines: [line({ quantity: 2 })] });
    expect(evaluateCoupon(coupon(rules), two).eligible).toBe(true);
  });

  it("SCOPE limits eligibility to matching lines and rejects when none match", () => {
    const rules = [{ type: "SCOPE", config: { includeBrands: ["house"] } }];
    expect(
      evaluateCoupon(coupon(rules), ctx({ lines: [line({ brandId: "second" })] })).eligible,
    ).toBe(false);
    expect(
      evaluateCoupon(coupon(rules), ctx({ lines: [line({ brandId: "house" })] })).eligible,
    ).toBe(true);
  });

  it("SCOPE excludes take precedence over includes", () => {
    const rules = [{ type: "SCOPE", config: { excludeProducts: ["p1"] } }];
    expect(
      evaluateCoupon(coupon(rules), ctx({ lines: [line({ productId: "p1" })] })).eligible,
    ).toBe(false);
  });

  it("WINDOW gates by time", () => {
    const rules = [{ type: "WINDOW", config: { startsAt: "2026-08-01", endsAt: "2026-08-05" } }];
    expect(evaluateCoupon(coupon(rules), ctx({ now: new Date("2026-08-03") })).eligible).toBe(true);
    expect(evaluateCoupon(coupon(rules), ctx({ now: new Date("2026-08-10") })).eligible).toBe(
      false,
    );
  });

  it("USAGE_LIMIT gates on global and per-customer counts (guest can't use per-customer)", () => {
    const global = [{ type: "USAGE_LIMIT", config: { maxTotal: 2 } }];
    expect(evaluateCoupon(coupon(global), ctx({ couponGlobalRedemptions: 2 })).eligible).toBe(
      false,
    );

    const perCustomer = [{ type: "USAGE_LIMIT", config: { maxPerCustomer: 1 } }];
    expect(evaluateCoupon(coupon(perCustomer), ctx({ customer: null })).eligible).toBe(false); // guest
    expect(
      evaluateCoupon(coupon(perCustomer), ctx({ customer, couponCustomerRedemptions: 1 })).eligible,
    ).toBe(false);
    expect(
      evaluateCoupon(coupon(perCustomer), ctx({ customer, couponCustomerRedemptions: 0 })).eligible,
    ).toBe(true);
  });

  it("FIRST_ORDER requires a signed-in customer with no prior orders", () => {
    const rules = [{ type: "FIRST_ORDER", config: {} }];
    expect(evaluateCoupon(coupon(rules), ctx({ customer: null })).eligible).toBe(false); // guest
    expect(evaluateCoupon(coupon(rules), ctx({ customer, hasPriorOrders: true })).eligible).toBe(
      false,
    );
    expect(evaluateCoupon(coupon(rules), ctx({ customer, hasPriorOrders: false })).eligible).toBe(
      true,
    );
  });

  it("CUSTOMER_ALLOWLIST admits only listed users", () => {
    const rules = [{ type: "CUSTOMER_ALLOWLIST", config: { userIds: ["u1"] } }];
    expect(evaluateCoupon(coupon(rules), ctx({ customer })).eligible).toBe(true);
    expect(
      evaluateCoupon(coupon(rules), ctx({ customer: { ...customer, id: "u2" } })).eligible,
    ).toBe(false);
  });

  it("VIP_ONLY checks the vip flag or a tag", () => {
    const flagRule = [{ type: "VIP_ONLY", config: {} }];
    expect(
      evaluateCoupon(coupon(flagRule), ctx({ customer: { ...customer, isVip: true } })).eligible,
    ).toBe(true);
    expect(evaluateCoupon(coupon(flagRule), ctx({ customer })).eligible).toBe(false);

    const tagRule = [{ type: "VIP_ONLY", config: { tag: "gold" } }];
    expect(
      evaluateCoupon(coupon(tagRule), ctx({ customer: { ...customer, tags: ["gold"] } })).eligible,
    ).toBe(true);
  });

  it("ONE_PER_CUSTOMER blocks a second use", () => {
    const rules = [{ type: "ONE_PER_CUSTOMER", config: {} }];
    expect(
      evaluateCoupon(coupon(rules), ctx({ customer, couponCustomerRedemptions: 0 })).eligible,
    ).toBe(true);
    expect(
      evaluateCoupon(coupon(rules), ctx({ customer, couponCustomerRedemptions: 1 })).eligible,
    ).toBe(false);
  });

  it("COUNTRY refuses an unknown destination rather than passing it (#746)", () => {
    // This test asserted `true` for the null case, and that is how the defect
    // survived: the suite recorded the pass as intended behaviour while no call
    // site had ever populated a destination, so every country-restricted
    // promotion was claimable from anywhere and green.
    const rules = [{ type: "COUNTRY", config: { in: ["IT"] } }];
    const unknown = evaluateCoupon(coupon(rules), ctx({ destinationCountry: null }));
    expect(unknown.eligible).toBe(false);
    // Its own reason: "we do not know where this is going" is a thing the buyer
    // can fix by adding an address, and it must not read as "not for you".
    expect(unknown.reasonKey).toBe("coupon.destination_unknown");
    expect(evaluateCoupon(coupon(rules), ctx({ destinationCountry: "US" })).eligible).toBe(false);
    expect(evaluateCoupon(coupon(rules), ctx({ destinationCountry: "IT" })).eligible).toBe(true);
  });

  it("🔴 F-488: COUNTRY compares upper-cased, both the rule's list and the destination", () => {
    const rules = [{ type: "COUNTRY", config: { in: ["it"], notIn: ["us"] } }];
    expect(evaluateCoupon(coupon(rules), ctx({ destinationCountry: "IT" })).eligible).toBe(true);
    expect(evaluateCoupon(coupon(rules), ctx({ destinationCountry: "it" })).eligible).toBe(true);
    const out = [{ type: "COUNTRY", config: { notIn: ["us"] } }];
    expect(evaluateCoupon(coupon(out), ctx({ destinationCountry: "US" })).eligible).toBe(false);
  });

  it("🔴 F-488: WINDOW excludes its end, as a campaign does", () => {
    const rules = [{ type: "WINDOW", config: { startsAt: "2026-08-01", endsAt: "2026-08-05" } }];
    const at = (iso: string) => evaluateCoupon(coupon(rules), ctx({ now: new Date(iso) }));
    expect(at("2026-08-01T00:00:00.000Z").eligible).toBe(true);
    expect(at("2026-08-04T23:59:59.999Z").eligible).toBe(true);
    expect(at("2026-08-05T00:00:00.000Z").eligible).toBe(false);
    expect(at("2026-08-05T00:00:00.000Z").reasonKey).toBe("coupon.expired");
  });

  it("all gates must pass; the first failing reason (key + params) is surfaced", () => {
    const rules = [
      { type: "MIN_TOTAL", config: { cents: 100000 } },
      { type: "MIN_ITEMS", config: { count: 5 } },
    ];
    const r = evaluateCoupon(coupon(rules), ctx({ subtotalCents: 150000, lines: [line()] }));
    expect(r.eligible).toBe(false);
    // MIN_TOTAL passes (150000 ≥ 100000); MIN_ITEMS fails (1 < 5) and surfaces first.
    expect(r.reasonKey).toBe("coupon.min_items");
    expect(r.reasonParams).toEqual({ count: 5 });
  });
});

describe("coupon registry (T5.4)", () => {
  it("a brand-new rule works WITHOUT editing the engine (gate + effect)", () => {
    // `config` is required on every handler (#828), which is the point: a rule
    // type registered without declaring what it reads is a compile error, and
    // this test is the "brand-new rule" it would first be missing from. Both
    // take no configuration, and `{}` says so — an empty declaration refuses
    // every key rather than accepting any.
    addTestCouponRule({
      type: "TEST_ONLY_GATE",
      kind: "gate",
      config: {},
      evaluate: (_c, cx) => (cx.subtotalCents > 0 ? { ok: true } : { ok: false, reason: "empty" }),
    });
    addTestCouponRule({
      type: "TEST_ONLY_EFFECT",
      kind: "effect",
      config: {},
      apply: () => ({ discountCents: 500 }),
    });

    const r = evaluateCoupon(
      coupon([
        { type: "TEST_ONLY_GATE", config: {} },
        { type: "TEST_ONLY_EFFECT", config: {} },
      ]),
      ctx(),
    );
    expect(r.eligible).toBe(true);
    expect(r.discountCents).toBe(500);

    removeTestCouponRule("TEST_ONLY_GATE");
    removeTestCouponRule("TEST_ONLY_EFFECT");
  });

  it("validateCouponRules rejects unknown types and bad config, accepts valid rules", () => {
    expect(validateCouponRules("nope")).toMatch(/must be an array/);
    expect(validateCouponRules([{ type: "NOPE", config: {} }])).toMatch(/unknown rule/i);
    // #828: an absent required key is named as absent, and a wrong-typed one is
    // named with the type it should have — two different mistakes, two
    // different sentences, both quoting the key.
    expect(validateCouponRules([{ type: "MIN_TOTAL", config: {} }])).toMatch(/cents is required/);
    expect(validateCouponRules([{ type: "MIN_TOTAL", config: { cents: "500" } }])).toMatch(
      /cents must be a whole number/,
    );
    expect(validateCouponRules([{ type: "MIN_TOTAL", config: { cent: 500 } }])).toMatch(
      /unknown key "cent"/,
    );
    expect(validateCouponRules([{ type: "MIN_TOTAL", config: { cents: 1000 } }])).toBeNull();
  });
});
