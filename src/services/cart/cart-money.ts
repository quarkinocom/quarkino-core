import { Money, type MoneyCurrency } from "../../lib/money/money.js";
import {
  computeTax,
  type TaxComponentAmount,
  type TaxLineInput,
  type TaxResult,
} from "../commerce/tax/compute.js";
import type { TaxContext } from "../commerce/tax/tax-context.service.js";

/**
 * Cart money (M29 T29.12) — pure. Composes the resolved line prices, the
 * discounts and the tax context into the numbers the customer sees.
 *
 * What changed here, and why it matters: this file used to divide by a
 * hard-coded `1.22` and call the answer VAT. It now knows **nothing** about a
 * rate, a country or a currency — it is handed a {@link TaxContext} that
 * already decided all three (T29.8) and a currency that came from the price
 * resolver (T29.9), and it asks {@link computeTax} for the money.
 *
 * Three properties it exists to guarantee:
 *
 *  - **`net + tax == total`, always.** The invariant is what an invoice is
 *    built on; it holds for INCLUSIVE, EXCLUSIVE and with discounts applied
 *    either side of the tax base.
 *  - **No "zero tax" line.** Under `tax_behavior = NONE` the tax block is
 *    `null` — absent, not a €0 row. A shop with no tax must not print one.
 *  - **Integer minor units throughout.** No `/100` anywhere: a ¥ cart and a
 *    3-decimal د.ت cart are as correct as a € one.
 */

/** The currency, as the wire carries it (mirrors `toPublicPrice`). */
export interface CartCurrency {
  code: string;
  minorUnit: number;
  symbol: string;
  symbolPosition: "BEFORE" | "AFTER";
}

/** One taxable thing in the cart: a product line, or a cart-level charge. */
export interface CartMoneyLine {
  id: string;
  amountMinor: number;
  /** Pins the line's tax class; omitted, the shop's default class applies. */
  taxClassKey?: string;
  /** An exempt line counts towards net but is never taxed. */
  exempt?: boolean;
}

/**
 * A cart-level charge that is not a product — gift packaging, a handling fee.
 * It is a taxable unit like any other, which is the whole point of routing it
 * through here rather than adding it to the total at the end.
 */
export interface CartCharge extends CartMoneyLine {
  /** Identifies the charge on the DTO (`gift_packaging`, …). */
  kind: string;
}

export interface CartTaxSummary {
  totalMinor: number;
  breakdown: TaxComponentAmount[];
  /** Net that carried no tax (exempt lines) — a reporting figure. */
  exemptAmountMinor: number;
  /** Set when the sale is taxable at 0% for a stated reason (export, RC). */
  zeroRatedReason?: string;
}

export interface CartMoney {
  currency: CartCurrency;
  /** Sum of line prices before any discount. */
  subtotalMinor: number;
  /** Cart-level charges (gift packaging …), already inside the total. */
  chargesMinor: number;
  /** Clamped to [0, subtotal + charges]. */
  discountMinor: number;
  /** What the customer pays. */
  totalMinor: number;
  /** The total ex tax. Equals the total when the shop charges no tax. */
  netMinor: number;
  /** `null` under `tax_behavior = NONE` — never a zero row. */
  tax: CartTaxSummary | null;
  giftPackaging: boolean;
}

export interface ComputeCartMoneyInput {
  currency: MoneyCurrency;
  lines: CartMoneyLine[];
  /** Cart-level charges; taxed on the same basis as the goods. */
  charges?: CartCharge[];
  /**
   * Discounts in application order. A `lineId` scopes one to a line; without
   * it the discount is allocated across the lines by value.
   */
  discounts?: { amountMinor: number; lineId?: string }[];
  /** Everything tax needs, already resolved (T29.8). Absent ⇒ no tax at all. */
  taxContext?: TaxContext | null;
  giftPackaging?: boolean;
}

/** The wire shape of a currency, with the defaults a bare `Currency` implies. */
export function toCartCurrency(currency: MoneyCurrency): CartCurrency {
  return {
    code: currency.code,
    minorUnit: currency.minorUnit,
    symbol: currency.symbol ?? currency.code,
    symbolPosition: currency.symbolPosition ?? "BEFORE",
  };
}

/** Sum amounts in one currency through Money, so the units are checked. */
function sum(amounts: number[], currency: MoneyCurrency): number {
  return amounts.reduce(
    (total, amount) => Money.of(total, currency).plus(Money.of(amount, currency)).amountMinor,
    0,
  );
}

export function computeCartMoney(input: ComputeCartMoneyInput): CartMoney {
  const currency = input.currency;
  const charges = input.charges ?? [];
  const units: CartMoneyLine[] = [...input.lines, ...charges];

  const subtotalMinor = sum(
    input.lines.map((line) => line.amountMinor),
    currency,
  );
  const chargesMinor = sum(
    charges.map((charge) => charge.amountMinor),
    currency,
  );
  const payableBase = subtotalMinor + chargesMinor;

  // A discount can never exceed what there is to discount — the clamp lives
  // here, once, rather than being re-derived by every caller.
  const requested = sum(
    (input.discounts ?? []).map((discount) => Math.max(0, discount.amountMinor)),
    currency,
  );
  const discountMinor = Math.min(requested, payableBase);
  const totalMinor = payableBase - discountMinor;

  const taxContext = input.taxContext ?? null;
  const behavior = taxContext?.behavior ?? "NONE";

  // NONE is not "tax of zero": there is no tax block at all, so no surface can
  // render a €0 tax row (AC2).
  if (!taxContext || behavior === "NONE") {
    return {
      currency: toCartCurrency(currency),
      subtotalMinor,
      chargesMinor,
      discountMinor,
      totalMinor,
      netMinor: totalMinor,
      tax: null,
      giftPackaging: input.giftPackaging ?? false,
    };
  }

  const taxLines: TaxLineInput[] = units.map((unit) => ({
    id: unit.id,
    amountMinor: unit.amountMinor,
    ...(unit.taxClassKey === undefined ? {} : { taxClassKey: unit.taxClassKey }),
    ...(unit.exempt === undefined ? {} : { exempt: unit.exempt }),
  }));

  const result: TaxResult = computeTax({
    currency,
    behavior,
    lines: taxLines,
    rates: taxContext.rates,
    ...(taxContext.defaultClassKey === undefined
      ? {}
      : { defaultClassKey: taxContext.defaultClassKey }),
    // The clamped discount is what is actually taken off, so it is what the
    // tax base sees — the cart and the invoice cannot disagree about it.
    discounts: discountMinor > 0 ? [{ amountMinor: discountMinor }] : [],
    discountTreatment: taxContext.discountTreatment,
    rounding: { strategy: taxContext.rounding },
    // Shipping is resolved at checkout (T29.14), never in the cart.
    zeroRated: taxContext.treatment.zeroRated,
  });

  /**
   * The block appears only when there is tax to report: an amount, or a stated
   * zero-rating (which an invoice must show). A shop whose destination has no
   * configured rate — or whose basket is empty — gets `null`, not a "€0 tax"
   * row the storefront would dutifully render (AC2).
   */
  const taxed = result.taxMinor !== 0 || result.zeroRatedReason !== undefined;
  const tax: CartTaxSummary | null = taxed
    ? {
        totalMinor: result.taxMinor,
        breakdown: result.breakdown.filter((component) => component.amountMinor !== 0),
        exemptAmountMinor: result.exemptAmountMinor,
        ...(result.zeroRatedReason === undefined
          ? {}
          : { zeroRatedReason: result.zeroRatedReason }),
      }
    : null;

  /**
   * The engine's gross IS the payable total, in every mode — which is why the
   * three cases that used to need special-casing collapse into one line:
   * EXCLUSIVE has added the tax on, INCLUSIVE already carried it, and a
   * zero-rated inclusive price has had it taken back OUT (so a reverse-charged
   * buyer pays the net, T29.8). `net` is then the total minus the tax, which
   * makes `net + tax == total` true by construction rather than by luck.
   */
  return {
    currency: toCartCurrency(currency),
    subtotalMinor,
    chargesMinor,
    discountMinor,
    totalMinor: result.grossMinor,
    netMinor: result.grossMinor - result.taxMinor,
    tax,
    giftPackaging: input.giftPackaging ?? false,
  };
}
