import { describe, expect, it } from "vitest";
import { Money, decimalToFraction, divideRound, sumMoney, type MoneyCurrency } from "./money.js";

/**
 * M29 T29.1 — the money value object's contract. These tests are the reason the
 * rest of the milestone can trust its numbers: exact arithmetic, honest
 * rounding, no lost cents, and a hard stop on mixing currencies.
 */

const EUR: MoneyCurrency = {
  code: "EUR",
  minorUnit: 2,
  symbol: "€",
  symbolPosition: "BEFORE",
  roundingMode: "HALF_UP",
};
const JPY: MoneyCurrency = { code: "JPY", minorUnit: 0, symbol: "¥", symbolPosition: "BEFORE" };
const TND: MoneyCurrency = { code: "TND", minorUnit: 3, symbol: "DT", symbolPosition: "AFTER" };
const USD: MoneyCurrency = { code: "USD", minorUnit: 2, symbol: "$" };

const eur = (minor: number) => Money.of(minor, EUR);

/**
 * A thrown money error carries a stable `messageKey` (the human text is resolved
 * from the i18n catalog by the error handler), so assertions target the key.
 */
function expectThrown(fn: () => unknown, messageKey: string, params?: Record<string, unknown>) {
  try {
    fn();
  } catch (err) {
    const e = err as { messageKey?: string; messageParams?: Record<string, unknown> };
    expect(e.messageKey).toBe(messageKey);
    if (params) expect(e.messageParams).toMatchObject(params);
    return;
  }
  throw new Error(`Expected a throw with messageKey "${messageKey}"`);
}

describe("decimalToFraction", () => {
  it("parses plain, fractional and exponent decimals exactly", () => {
    expect(decimalToFraction("9.975", "x")).toEqual({ num: 9975n, den: 1000n });
    expect(decimalToFraction(22, "x")).toEqual({ num: 22n, den: 1n });
    expect(decimalToFraction("-0.5", "x")).toEqual({ num: -5n, den: 10n });
    // A tiny number stringifies to exponent form — it must still be exact.
    expect(decimalToFraction(1e-7, "x")).toEqual({ num: 1n, den: 10000000n });
  });

  it("rejects anything that is not a number", () => {
    expectThrown(() => decimalToFraction("abc", "rate"), "money.invalid_number", { what: "rate" });
    expectThrown(() => decimalToFraction(Number.NaN, "rate"), "money.invalid_number");
    expectThrown(() => decimalToFraction(Number.POSITIVE_INFINITY, "rate"), "money.invalid_number");
  });
});

describe("divideRound", () => {
  it("applies each rounding mode at the .5 boundary", () => {
    expect(divideRound(5n, 2n, "HALF_UP")).toBe(3n);
    expect(divideRound(5n, 2n, "HALF_EVEN")).toBe(2n); // 2.5 → 2 (even)
    expect(divideRound(7n, 2n, "HALF_EVEN")).toBe(4n); // 3.5 → 4 (even)
    expect(divideRound(5n, 2n, "DOWN")).toBe(2n);
    expect(divideRound(5n, 2n, "UP")).toBe(3n);
  });

  it("rounds symmetrically around zero (half away from zero)", () => {
    expect(divideRound(-5n, 2n, "HALF_UP")).toBe(-3n);
    expect(divideRound(-5n, 2n, "DOWN")).toBe(-2n);
    expect(divideRound(-5n, 2n, "UP")).toBe(-3n);
  });

  it("normalizes a negative divisor instead of flipping the rounding", () => {
    expect(divideRound(5n, -2n, "HALF_UP")).toBe(-3n);
  });
});

describe("Money construction", () => {
  it("only accepts integer minor amounts", () => {
    expect(eur(120000).amountMinor).toBe(120000);
    expectThrown(() => Money.of(12.5, EUR), "money.invalid_amount");
    expectThrown(() => Money.of(Number.NaN, EUR), "money.invalid_amount");
  });

  it("rejects a currency without a usable minor unit", () => {
    expectThrown(() => Money.of(1, { code: "XXX", minorUnit: -1 }), "money.invalid_currency");
    expectThrown(() => Money.of(1, { code: "", minorUnit: 2 }), "money.invalid_currency");
  });

  it("is immutable", () => {
    const m = eur(100);
    expect(Object.isFrozen(m)).toBe(true);
  });
});

describe("Money arithmetic", () => {
  it("adds and subtracts within one currency", () => {
    expect(eur(1000).plus(eur(250)).amountMinor).toBe(1250);
    expect(eur(1000).minus(eur(250)).amountMinor).toBe(750);
    expect(eur(1000).negated().amountMinor).toBe(-1000);
    expect(eur(-1000).absolute().amountMinor).toBe(1000);
  });

  it("refuses to combine two currencies", () => {
    expectThrown(() => eur(1000).plus(Money.of(1000, USD)), "money.currency_mismatch", {
      left: "EUR",
      right: "USD",
    });
    expectThrown(() => eur(1000).minus(Money.of(1000, USD)), "money.currency_mismatch");
    expectThrown(() => eur(1000).compareTo(Money.of(1000, USD)), "money.currency_mismatch");
    expect(eur(1000).equals(Money.of(1000, USD))).toBe(false);
  });

  it("compares, clamps and reports sign", () => {
    expect(eur(100).compareTo(eur(200))).toBe(-1);
    expect(eur(200).compareTo(eur(200))).toBe(0);
    expect(eur(300).compareTo(eur(200))).toBe(1);
    expect(eur(-5).isNegative()).toBe(true);
    expect(eur(0).isZero()).toBe(true);
    expect(eur(5).isPositive()).toBe(true);
    expect(eur(-50).clamp(Money.zero(EUR), eur(100)).amountMinor).toBe(0);
    expect(eur(500).clamp(Money.zero(EUR), eur(100)).amountMinor).toBe(100);
  });

  it("sums a list, empty included", () => {
    expect(sumMoney([eur(100), eur(250)], EUR).amountMinor).toBe(350);
    expect(sumMoney([], EUR).amountMinor).toBe(0);
  });
});

describe("Money percentage & division", () => {
  it("reproduces today's inclusive-VAT back-out exactly", () => {
    // The numbers the pre-M29 cart/order money produced with `Math.round(x/1.22)`.
    expect(eur(126000).dividedBy("1.22").amountMinor).toBe(103279);
    expect(eur(120000).dividedBy("1.22").amountMinor).toBe(98361);
  });

  it("applies a fractional percent exactly (no float drift)", () => {
    // 9.975% of 105000 = 10473.75 → half-up 10474.
    expect(eur(105000).percentage("9.975").amountMinor).toBe(10474);
    expect(eur(105000).percentage("9.975", "DOWN").amountMinor).toBe(10473);
    expect(eur(100000).percentage(22).amountMinor).toBe(22000);
  });

  it("honors the rounding mode at the half boundary, both signs", () => {
    expect(eur(5).percentage(10, "HALF_UP").amountMinor).toBe(1); // 0.5 → 1
    expect(eur(5).percentage(10, "HALF_EVEN").amountMinor).toBe(0); // 0.5 → 0 (even)
    expect(eur(15).percentage(10, "HALF_EVEN").amountMinor).toBe(2); // 1.5 → 2 (even)
    expect(eur(-5).percentage(10, "HALF_UP").amountMinor).toBe(-1);
  });

  it("multiplies and divides by an exact factor", () => {
    expect(eur(1000).times("1.5").amountMinor).toBe(1500);
    expect(eur(1000).times("0.333").amountMinor).toBe(333);
    expect(eur(1000).dividedBy(3).amountMinor).toBe(333);
    expectThrown(() => eur(1000).dividedBy(0), "money.invalid_number", { what: "divisor" });
  });

  it("matches an independent exact computation over a fuzz sweep", () => {
    // An intentionally separate BigInt reference: if any float crept into the
    // implementation, these would diverge somewhere across the sweep.
    let seed = 987654321;
    const next = (max: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % max;
    };
    for (let i = 0; i < 300; i += 1) {
      const amount = next(50_000_000) - 10_000_000;
      const milliPercent = next(100_000); // percent with 3 decimals, 0…100
      const percent = (milliPercent / 1000).toFixed(3);
      const num = BigInt(amount) * BigInt(milliPercent);
      const den = 1000n * 100n;
      const abs = num < 0n ? -num : num;
      const q = abs / den;
      const expectedAbs = abs % den >= den / 2n + (den % 2n) ? q + 1n : q;
      const expected = Number(num < 0n ? -expectedAbs : expectedAbs);
      expect(eur(amount).percentage(percent, "HALF_UP").amountMinor).toBe(expected);
    }
  });
});

describe("Money.allocate", () => {
  it("splits proportionally and loses nothing", () => {
    const parts = eur(1000).allocate([600, 300, 100]);
    expect(parts.map((p) => p.amountMinor)).toEqual([600, 300, 100]);
    expect(sumMoney(parts, EUR).amountMinor).toBe(1000);
  });

  it("gives the leftover units to the largest remainders", () => {
    // 100 over 3 equal weights = 33.33… → 34/33/33 (first two remainders tie,
    // earlier index wins) and the parts still sum to 100.
    const parts = eur(100).allocate([1, 1, 1]);
    expect(parts.map((p) => p.amountMinor)).toEqual([34, 33, 33]);
    expect(sumMoney(parts, EUR).amountMinor).toBe(100);
  });

  it("splits evenly when every weight is zero", () => {
    const parts = eur(10).allocate([0, 0, 0]);
    expect(parts.map((p) => p.amountMinor)).toEqual([4, 3, 3]);
    expect(sumMoney(parts, EUR).amountMinor).toBe(10);
  });

  it("handles a single weight, a zero total and negative amounts", () => {
    expect(
      eur(999)
        .allocate([7])
        .map((p) => p.amountMinor),
    ).toEqual([999]);
    expect(
      Money.zero(EUR)
        .allocate([5, 5])
        .map((p) => p.amountMinor),
    ).toEqual([0, 0]);
    const refund = eur(-1000).allocate([600, 400]);
    expect(refund.map((p) => p.amountMinor)).toEqual([-600, -400]);
    expect(sumMoney(refund, EUR).amountMinor).toBe(-1000);
  });

  it("rejects an empty or invalid weight set", () => {
    expectThrown(() => eur(100).allocate([]), "money.invalid_allocation");
    expectThrown(() => eur(100).allocate([-1, 2]), "money.invalid_allocation");
    expectThrown(() => eur(100).allocate([1.5, 2]), "money.invalid_allocation");
  });

  it("never loses or invents a unit across a fuzz sweep", () => {
    let seed = 24680;
    const next = (max: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % max;
    };
    for (let i = 0; i < 200; i += 1) {
      const total = next(1_000_000) - 200_000;
      const count = 1 + next(6);
      const weights = Array.from({ length: count }, () => next(5000));
      const parts = eur(total).allocate(weights);
      expect(parts).toHaveLength(count);
      expect(sumMoney(parts, EUR).amountMinor).toBe(total);
    }
  });
});

describe("Money.convertTo", () => {
  it("converts between 2-decimal currencies", () => {
    // €1,200.00 at 1.0856 → $1,302.72
    expect(eur(120000).convertTo(USD, "1.0856").amountMinor).toBe(130272);
  });

  it("respects a minor-unit change in both directions", () => {
    // €1,200.00 at 160 JPY/EUR → ¥192,000 (JPY has no minor unit).
    expect(eur(120000).convertTo(JPY, "160").amountMinor).toBe(192000);
    // ¥192,000 back at 0.00625 EUR/JPY → €1,200.00.
    expect(Money.of(192000, JPY).convertTo(EUR, "0.00625").amountMinor).toBe(120000);
    // €10.00 at 3.3 TND/EUR → 33.000 TND (3 minor digits).
    expect(eur(1000).convertTo(TND, "3.3").amountMinor).toBe(33000);
  });

  it("rejects a non-positive or unparseable rate", () => {
    expectThrown(() => eur(1000).convertTo(USD, "0"), "money.invalid_rate");
    expectThrown(() => eur(1000).convertTo(USD, "-1"), "money.invalid_rate");
    expectThrown(() => eur(1000).convertTo(USD, "abc"), "money.invalid_number");
  });
});

describe("Money presentation", () => {
  it("renders the exact decimal string per minor unit", () => {
    expect(eur(120000).toDecimalString()).toBe("1200.00");
    expect(eur(-5).toDecimalString()).toBe("-0.05");
    expect(Money.of(192000, JPY).toDecimalString()).toBe("192000");
    expect(Money.of(33000, TND).toDecimalString()).toBe("33.000");
  });

  it("formats for a locale with the currency's symbol and side", () => {
    expect(eur(120000).format("en")).toBe("€1,200.00");
    expect(Money.of(192000, JPY).format("en")).toBe("¥192,000");
    expect(Money.of(33000, TND).format("en")).toBe("33.000 DT");
  });

  it("keeps the sign in front of the symbol", () => {
    expect(eur(-120000).format("en")).toBe("-€1,200.00");
  });

  it("localizes the digits and separators for the reader's locale", () => {
    const fa = eur(120000).format("fa");
    expect(fa).toContain("€");
    expect(fa).toContain("۱"); // Persian digits, not ASCII
    expect(fa).not.toBe(eur(120000).format("en"));
  });

  it("uses the currency's own separators when it declares them", () => {
    const irt: MoneyCurrency = {
      code: "IRT",
      minorUnit: 0,
      symbol: "تومان",
      symbolPosition: "AFTER",
      thousandSeparator: "٬",
    };
    expect(Money.of(1200000, irt).format("en")).toBe("1٬200٬000 تومان");
  });

  it("falls back to the code when the currency has no symbol", () => {
    expect(Money.of(1000, { code: "XAF", minorUnit: 2 }).format("en")).toBe("XAF10.00");
  });

  it("serializes to the wire shape", () => {
    expect(eur(120000).toJSON()).toEqual({ amountMinor: 120000, currency: "EUR" });
  });
});
