import { describe, expect, it } from "vitest";
import { evaluateCoupon } from "../../src/services/coupon/engine.js";
import { validateCouponRules } from "../../src/services/coupon/registry.js";
import { usesDestinationDivision } from "../../src/services/coupon/rules/gates.js";
import type { CouponContext, CouponLine, CouponRule } from "../../src/services/coupon/types.js";

/**
 * "Free shipping to Tehran" (M54 T54.7, #724).
 *
 * ## What the registry seam buys, and why this file is unit-level
 *
 * The gate was added as one more rule type in `rules/gates.ts`, and the engine
 * was not touched. So it can be evaluated in isolation, against a context
 * built by hand, with no database anywhere — which is the property that makes
 * a promotion rule cheap to get right. The one thing that needs a database is the FREEZING (AC 4), and
 * that is `test/integration/coupon-division-freeze.test.ts`.
 *
 * ## The four cases, and the one that is the whole point
 *
 * inside the named place · outside it · **a descendant several levels down** ·
 * and a **null path**. The third is what the feature is for: naming a province
 * must cover every city and neighbourhood in it. The fourth is AC 3, and it
 * must REFUSE — an unasked question is not a passed one.
 */

const IRAN = "d_iran";
const TEHRAN_PROVINCE = "d_tehran_p";
const TEHRAN_CITY = "d_tehran_c";
const YOUSEF_ABAD = "d_yousef";

/** As the service builds it: ancestors AND the place itself. */
const PATH_YOUSEF_ABAD = `/${IRAN}/${TEHRAN_PROVINCE}/${TEHRAN_CITY}/${YOUSEF_ABAD}/`;

function line(): CouponLine {
  return { productId: "p1", unitPriceCents: 100000, quantity: 1, brandId: null, collectionIds: [] };
}

function ctx(over: Partial<CouponContext> = {}): CouponContext {
  const lines = over.lines ?? [line()];
  return {
    now: new Date("2026-09-06T12:00:00Z"),
    currency: "EUR",
    destinationCountry: null,
    destinationDivisionPath: null,
    lines,
    subtotalCents: lines.reduce((sum, l) => sum + l.unitPriceCents, 0),
    customer: null,
    hasPriorOrders: false,
    couponGlobalRedemptions: 0,
    couponCustomerRedemptions: 0,
    rulebookRedemptions: null,
    rulebookCustomerRedemptions: null,
    inAudience: null,
    ...over,
  };
}

const gatedOn = (...divisionIds: string[]): CouponRule[] => [
  { type: "SHIP_TO_DIVISION", config: { divisionIds } },
];
const evaluate = (rules: CouponRule[], over: Partial<CouponContext> = {}) =>
  evaluateCoupon({ isActive: true, rules }, ctx(over));

describe("a coupon that gates on where it is going (M54 T54.7)", () => {
  // --- AC 1: the seam ------------------------------------------------------

  it("AC1 — the gate is a rule type the registry holds, so the engine knows it without knowing it", () => {
    // `validateCouponRules` walks the registry. An unknown type is rejected
    // there, so the rule being accepted IS the evidence it was registered
    // through the seam rather than special-cased inside the engine.
    expect(validateCouponRules(gatedOn(TEHRAN_PROVINCE))).toBeNull();
    expect(validateCouponRules([{ type: "SHIP_TO_NOWHERE", config: {} }])).toContain(
      "unknown rule type",
    );
  });

  it("AC1 — the service's predicate and the gate agree on when a destination is needed", () => {
    // One predicate, so the query the service spends and the refusal the gate
    // gives cannot come apart — the `usesAudience` discipline.
    expect(usesDestinationDivision(gatedOn(TEHRAN_PROVINCE))).toBe(true);
    expect(usesDestinationDivision([{ type: "MIN_TOTAL" }])).toBe(false);
  });

  // --- AC 2: inside, outside, and deep -------------------------------------

  it("AC2 — a cart shipping to the named place passes", () => {
    const result = evaluate(gatedOn(YOUSEF_ABAD), { destinationDivisionPath: PATH_YOUSEF_ABAD });
    expect(result.eligible).toBe(true);
  });

  it("AC2 — a cart shipping SEVERAL levels inside the named place passes", () => {
    // The point of the feature: "to Tehran province" must cover a neighbourhood
    // three levels down, in one comparison and with no recursion.
    expect(
      evaluate(gatedOn(TEHRAN_PROVINCE), { destinationDivisionPath: PATH_YOUSEF_ABAD }).eligible,
    ).toBe(true);
    expect(evaluate(gatedOn(IRAN), { destinationDivisionPath: PATH_YOUSEF_ABAD }).eligible).toBe(
      true,
    );
  });

  it("AC2 — a cart shipping outside it fails with a specific, translatable reason", () => {
    const result = evaluate(gatedOn("d_isfahan"), { destinationDivisionPath: PATH_YOUSEF_ABAD });
    expect(result.eligible).toBe(false);
    expect(result.reasonKey).toBe("coupon.wrong_destination");
  });

  it("AC2 — a rule may name several places, and any one of them is enough", () => {
    expect(
      evaluate(gatedOn("d_isfahan", TEHRAN_CITY), { destinationDivisionPath: PATH_YOUSEF_ABAD })
        .eligible,
    ).toBe(true);
  });

  it("AC2 — an id that is a SUBSTRING of a path segment does not pass", () => {
    // `/d_tehran_p/` must not satisfy a rule naming `d_tehran`. The obvious
    // implementation — `path.includes(id)` — grants free shipping to a province
    // the promotion never named.
    const result = evaluate(gatedOn("d_tehran"), { destinationDivisionPath: PATH_YOUSEF_ABAD });
    expect(result.eligible).toBe(false);
  });

  // --- AC 3: the null path REFUSES -----------------------------------------

  it("AC3 — a cart with no destination is REFUSED, never silently passed", () => {
    // The declared answer, and the one that must not be "fixed" into a pass. A
    // destination gate that admitted everybody when nobody had checked would be
    // "free shipping to Tehran" honoured for every address on earth — and it
    // would look right in every test that had an address.
    const result = evaluate(gatedOn(TEHRAN_PROVINCE), { destinationDivisionPath: null });
    expect(result.eligible).toBe(false);
    expect(result.reasonKey).toBe("coupon.destination_unknown");
    // And the refusal is DISTINGUISHABLE from "you are in the wrong place",
    // because those are different things to tell a customer.
    expect(result.reasonKey).not.toBe("coupon.wrong_destination");
  });

  it("AC3 — the two destination gates now refuse an unknown destination alike", () => {
    // This asserted the DIFFERENCE: `COUNTRY` passed on null and this gate did
    // not, because copying that shape would have made this one wrong on its
    // first day. #746 fixed `COUNTRY` rather than leaving the contrast standing,
    // so the assertion is now that they agree — and it still fails if either one
    // goes back to passing an unasked question.
    const country = evaluateCoupon(
      { isActive: true, rules: [{ type: "COUNTRY", config: { in: ["IT"] } }] },
      ctx({ destinationCountry: null }),
    );
    expect(country.eligible).toBe(false);
    expect(country.reasonKey).toBe("coupon.destination_unknown");
    expect(evaluate(gatedOn(TEHRAN_PROVINCE)).eligible).toBe(false);
  });

  // --- AC 6: a malformed config is refused at AUTHORING time ---------------

  it("AC6 — validate refuses a malformed config when it is written, not when it is redeemed", () => {
    for (const config of [
      {},
      { divisionIds: [] },
      { divisionIds: "d_tehran" },
      { divisionIds: [1] },
    ]) {
      // The message names the rule and the field, because an operator reading
      // it is deciding what to type next.
      expect(validateCouponRules([{ type: "SHIP_TO_DIVISION", config }])).toContain("divisionIds");
    }
    expect(validateCouponRules(gatedOn(TEHRAN_PROVINCE))).toBeNull();
  });
});
