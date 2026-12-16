import { BadRequestError } from "../../utils/app-error.js";

/**
 * The money value object (M29 T29.1). Every amount in the system is an INTEGER
 * number of a currency's minor units, and every operation that can produce a
 * fraction takes an explicit rounding decision — so the same inputs always yield
 * the same cents, on every machine, forever.
 *
 * Three rules this module exists to enforce:
 *
 *   1. **No floats.** All arithmetic runs on `bigint` fractions; a percentage or
 *      an exchange rate is converted to an exact `num/den` pair before it is
 *      multiplied. `0.1 + 0.2` never happens to a price.
 *   2. **No implicit currency.** Adding EUR to USD throws rather than producing
 *      a plausible-looking wrong number, and a currency's `minorUnit` is honored
 *      (JPY has 0 decimals, TND has 3 — "divide by 100" is a bug, not a rule).
 *   3. **No lost cents.** {@link Money.allocate} splits an amount across weights
 *      with the largest-remainder method, so the parts always sum back to the
 *      whole — the property a discount or a multi-component tax split needs.
 *
 * A class (rather than the loose helpers used elsewhere in this codebase) is the
 * deliberate exception: money is the one place where an immutable value object
 * with a closed operation set is worth more than symmetry with its neighbors.
 * It stays pure — no I/O, no DB, importable from a worker.
 */

/** How a fractional minor unit is resolved. Mirrors the `RoundingMode` enum. */
export type MoneyRounding = "HALF_UP" | "HALF_EVEN" | "DOWN" | "UP";

/** The currency facts the money layer needs — a projection of a `Currency` row. */
export interface MoneyCurrency {
  /** ISO-4217 alphabetic code, upper-case. */
  code: string;
  /** Digits after the decimal point (EUR 2, JPY 0, TND 3). */
  minorUnit: number;
  symbol?: string;
  symbolPosition?: "BEFORE" | "AFTER";
  /** Set to override the reader locale's own separators (else Intl decides). */
  decimalSeparator?: string | null;
  thousandSeparator?: string | null;
  /** The default rounding for operations on this currency. */
  roundingMode?: MoneyRounding;
}

const MAX_MINOR_UNIT = 8;

interface Fraction {
  num: bigint;
  den: bigint;
}

function pow10(exp: number): bigint {
  return 10n ** BigInt(exp);
}

/**
 * Exact decimal → fraction. Accepts a JS number or a decimal string (including
 * exponent form, which `Number.prototype.toString` produces for small values),
 * so a rate of `0.0000001` is as exact as `"9.975"`.
 */
export function decimalToFraction(value: number | string, what: string): Fraction {
  const raw = typeof value === "number" ? String(value) : value.trim();
  if (typeof value === "number" && !Number.isFinite(value)) {
    throw new BadRequestError({ messageKey: "money.invalid_number", params: { what } });
  }
  const match = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(raw);
  if (!match || (match[2] === "" && (match[3] ?? "") === "")) {
    throw new BadRequestError({ messageKey: "money.invalid_number", params: { what } });
  }
  const sign = match[1] === "-" ? -1n : 1n;
  const intPart = match[2] === "" ? "0" : match[2]!;
  const fracPart = match[3] ?? "";
  const exponent = match[4] ? Number(match[4]) : 0;

  let num = BigInt(intPart + fracPart) * sign;
  let den = pow10(fracPart.length);
  if (exponent > 0) num *= pow10(exponent);
  else if (exponent < 0) den *= pow10(-exponent);
  return { num, den };
}

/**
 * Integer division with an explicit rounding mode. `HALF_UP` rounds halves away
 * from zero (the accounting default, and what `Math.round` did on the positive
 * amounts this codebase used before); `HALF_EVEN` is banker's rounding.
 */
export function divideRound(num: bigint, den: bigint, mode: MoneyRounding): bigint {
  if (den === 0n) {
    throw new BadRequestError({ messageKey: "money.invalid_number", params: { what: "divisor" } });
  }
  // Normalize the sign onto the numerator so the remainder logic works on
  // magnitudes and rounding is symmetric around zero.
  let n = num;
  let d = den;
  if (d < 0n) {
    n = -n;
    d = -d;
  }
  const negative = n < 0n;
  const abs = negative ? -n : n;
  const q = abs / d;
  const r = abs % d;

  let result = q;
  if (r !== 0n) {
    switch (mode) {
      case "DOWN":
        break;
      case "UP":
        result = q + 1n;
        break;
      case "HALF_UP":
        if (r * 2n >= d) result = q + 1n;
        break;
      case "HALF_EVEN": {
        const twice = r * 2n;
        if (twice > d || (twice === d && q % 2n === 1n)) result = q + 1n;
        break;
      }
    }
  }
  return negative ? -result : result;
}

function assertValidCurrency(currency: MoneyCurrency): void {
  const ok =
    typeof currency?.code === "string" &&
    currency.code.length > 0 &&
    Number.isInteger(currency.minorUnit) &&
    currency.minorUnit >= 0 &&
    currency.minorUnit <= MAX_MINOR_UNIT;
  if (!ok) {
    throw new BadRequestError({
      messageKey: "money.invalid_currency",
      params: { currency: String(currency?.code ?? "") },
    });
  }
}

export class Money {
  /** The amount as an integer count of `currency.minorUnit` units. */
  public readonly amountMinor: number;
  public readonly currency: MoneyCurrency;

  private constructor(amountMinor: number, currency: MoneyCurrency) {
    this.amountMinor = amountMinor;
    this.currency = currency;
    Object.freeze(this);
  }

  /** Build from an integer minor amount (the only way in — no float entry point). */
  static of(amountMinor: number, currency: MoneyCurrency): Money {
    assertValidCurrency(currency);
    if (!Number.isSafeInteger(amountMinor)) {
      throw new BadRequestError({
        messageKey: "money.invalid_amount",
        params: { amount: String(amountMinor) },
      });
    }
    return new Money(amountMinor, currency);
  }

  static zero(currency: MoneyCurrency): Money {
    return Money.of(0, currency);
  }

  private get rounding(): MoneyRounding {
    return this.currency.roundingMode ?? "HALF_UP";
  }

  private assertSameCurrency(other: Money): void {
    if (other.currency.code !== this.currency.code) {
      throw new BadRequestError({
        messageKey: "money.currency_mismatch",
        params: { left: this.currency.code, right: other.currency.code },
      });
    }
  }

  plus(other: Money): Money {
    this.assertSameCurrency(other);
    return Money.of(this.amountMinor + other.amountMinor, this.currency);
  }

  minus(other: Money): Money {
    this.assertSameCurrency(other);
    return Money.of(this.amountMinor - other.amountMinor, this.currency);
  }

  negated(): Money {
    return Money.of(-this.amountMinor, this.currency);
  }

  absolute(): Money {
    return Money.of(Math.abs(this.amountMinor), this.currency);
  }

  isZero(): boolean {
    return this.amountMinor === 0;
  }

  isNegative(): boolean {
    return this.amountMinor < 0;
  }

  isPositive(): boolean {
    return this.amountMinor > 0;
  }

  /** −1 / 0 / 1. Throws on a currency mismatch (comparing EUR to USD is a bug). */
  compareTo(other: Money): number {
    this.assertSameCurrency(other);
    if (this.amountMinor === other.amountMinor) return 0;
    return this.amountMinor < other.amountMinor ? -1 : 1;
  }

  equals(other: Money): boolean {
    return this.currency.code === other.currency.code && this.amountMinor === other.amountMinor;
  }

  /** Clamp into `[min, max]` (same currency), for "never below zero" money rules. */
  clamp(min: Money, max: Money): Money {
    this.assertSameCurrency(min);
    this.assertSameCurrency(max);
    if (this.amountMinor < min.amountMinor) return min;
    if (this.amountMinor > max.amountMinor) return max;
    return this;
  }

  /** Multiply by an exact decimal factor (string or number), then round. */
  times(factor: number | string, mode: MoneyRounding = this.rounding): Money {
    const f = decimalToFraction(factor, "factor");
    const result = divideRound(BigInt(this.amountMinor) * f.num, f.den, mode);
    return Money.of(Number(result), this.currency);
  }

  /**
   * Divide by an exact decimal divisor, then round. This is how an INCLUSIVE
   * tax is backed out of a gross amount (`gross ÷ 1.22`), so it has to be exact
   * and explicitly rounded rather than a float division.
   */
  dividedBy(divisor: number | string, mode: MoneyRounding = this.rounding): Money {
    const d = decimalToFraction(divisor, "divisor");
    if (d.num === 0n) {
      throw new BadRequestError({
        messageKey: "money.invalid_number",
        params: { what: "divisor" },
      });
    }
    const result = divideRound(BigInt(this.amountMinor) * d.den, d.num, mode);
    return Money.of(Number(result), this.currency);
  }

  /** `percent`% of this amount (e.g. `22` → 22%), rounded once at the end. */
  percentage(percent: number | string, mode: MoneyRounding = this.rounding): Money {
    const p = decimalToFraction(percent, "percent");
    const result = divideRound(BigInt(this.amountMinor) * p.num, p.den * 100n, mode);
    return Money.of(Number(result), this.currency);
  }

  /**
   * Split this amount across integer `weights` so the parts sum back to it
   * EXACTLY (largest-remainder). All-zero weights split as evenly as possible.
   * Weights are integer minor amounts (line totals) or integer-scaled percents —
   * keeping them integral is what makes the invariant provable.
   */
  allocate(weights: number[]): Money[] {
    if (weights.length === 0) {
      throw new BadRequestError({ messageKey: "money.invalid_allocation" });
    }
    if (weights.some((w) => !Number.isSafeInteger(w) || w < 0)) {
      throw new BadRequestError({ messageKey: "money.invalid_allocation" });
    }

    const negative = this.amountMinor < 0;
    const total = BigInt(Math.abs(this.amountMinor));
    const w = weights.map((x) => BigInt(x));
    const sum = w.reduce((a, b) => a + b, 0n);
    const count = BigInt(weights.length);

    const parts: bigint[] = [];
    const remainders: bigint[] = [];
    if (sum === 0n) {
      const base = total / count;
      const rest = total % count;
      for (let i = 0; i < weights.length; i += 1) {
        parts.push(base);
        // The earliest slots absorb the leftover units, deterministically.
        remainders.push(BigInt(i) < rest ? 1n : 0n);
      }
    } else {
      for (const weight of w) {
        parts.push((total * weight) / sum);
        remainders.push((total * weight) % sum);
      }
    }

    let leftover = total - parts.reduce((a, b) => a + b, 0n);
    if (sum === 0n) {
      // Even split: the precomputed 0/1 remainders already say who gets a unit.
      for (let i = 0; i < parts.length && leftover > 0n; i += 1) {
        if (remainders[i] === 1n) {
          parts[i] = parts[i]! + 1n;
          leftover -= 1n;
        }
      }
    } else {
      // Largest remainder first; ties go to the earlier index (stable, testable).
      const order = parts
        .map((_, i) => i)
        .sort((a, b) => {
          const ra = remainders[a]!;
          const rb = remainders[b]!;
          if (ra === rb) return a - b;
          return ra > rb ? -1 : 1;
        });
      for (let i = 0; i < order.length && leftover > 0n; i += 1) {
        const idx = order[i]!;
        parts[idx] = parts[idx]! + 1n;
        leftover -= 1n;
      }
    }

    return parts.map((p) => Money.of(Number(negative ? -p : p), this.currency));
  }

  /**
   * Convert to another currency at `rate` (units of target per 1 unit of this
   * currency, in MAJOR units). The minor-unit difference is part of the maths,
   * so EUR(2) → JPY(0) is exact rather than 100× wrong.
   */
  convertTo(target: MoneyCurrency, rate: number | string, mode?: MoneyRounding): Money {
    assertValidCurrency(target);
    const r = decimalToFraction(rate, "rate");
    if (r.num <= 0n) {
      throw new BadRequestError({
        messageKey: "money.invalid_rate",
        params: { rate: String(rate) },
      });
    }
    let num = BigInt(this.amountMinor) * r.num;
    let den = r.den;
    const shift = target.minorUnit - this.currency.minorUnit;
    if (shift > 0) num *= pow10(shift);
    else if (shift < 0) den *= pow10(-shift);

    const result = divideRound(num, den, mode ?? target.roundingMode ?? this.rounding);
    return Money.of(Number(result), target);
  }

  /** Exact decimal string, e.g. `-1200.00` (EUR) or `192000` (JPY). */
  toDecimalString(): string {
    const digits = this.currency.minorUnit;
    const negative = this.amountMinor < 0;
    const abs = String(Math.abs(this.amountMinor)).padStart(digits + 1, "0");
    const intPart = abs.slice(0, abs.length - digits);
    const fracPart = digits > 0 ? abs.slice(abs.length - digits) : "";
    const body = digits > 0 ? `${intPart}.${fracPart}` : intPart;
    return negative ? `-${body}` : body;
  }

  /**
   * Human presentation for a locale. The number is grouped by Intl (so `fa`
   * gets Persian digits and its own separators) unless the currency overrides
   * the separators, in which case grouping is done here — deterministically.
   * The symbol side comes from the currency, and the sign always leads, so a
   * negative never renders as `€-12.00`.
   */
  format(locale: string): string {
    const digits = this.currency.minorUnit;
    const negative = this.amountMinor < 0;
    const absolute = this.absolute();
    const decimal = absolute.toDecimalString();

    let body: string;
    if (this.currency.decimalSeparator || this.currency.thousandSeparator) {
      const [intPart = "0", fracPart = ""] = decimal.split(".");
      const grouped = intPart.replace(
        /\B(?=(\d{3})+(?!\d))/g,
        this.currency.thousandSeparator ?? ",",
      );
      body = digits > 0 ? `${grouped}${this.currency.decimalSeparator ?? "."}${fracPart}` : grouped;
    } else {
      body = formatDecimal(decimal, locale, digits);
    }

    const symbol = this.currency.symbol ?? this.currency.code;
    const withSymbol =
      (this.currency.symbolPosition ?? "BEFORE") === "AFTER"
        ? `${body} ${symbol}`
        : `${symbol}${body}`;
    return negative ? `-${withSymbol}` : withSymbol;
  }

  /** Wire shape: the integer amount plus the currency it is denominated in. */
  toJSON(): { amountMinor: number; currency: string } {
    return { amountMinor: this.amountMinor, currency: this.currency.code };
  }
}

/**
 * Group + localize an exact decimal string. `Intl.NumberFormat` accepts a string
 * on Node 20+, so large amounts stay exact (no float round-trip); if a runtime
 * ever rejects it we fall back to the plain digits rather than throwing inside a
 * formatter.
 */
function formatDecimal(decimal: string, locale: string, digits: number): string {
  try {
    return new Intl.NumberFormat(locale, {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
      useGrouping: true,
    }).format(decimal as unknown as number);
  } catch {
    return decimal;
  }
}

/** Sum a list of same-currency amounts (empty ⇒ zero in `currency`). */
export function sumMoney(amounts: Money[], currency: MoneyCurrency): Money {
  return amounts.reduce((acc, m) => acc.plus(m), Money.zero(currency));
}
