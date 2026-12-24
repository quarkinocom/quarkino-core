import type { Conversion, ShippingQuoteContext } from "./types.js";

/**
 * An amount of a rule's config in the ORDER's currency: as written where the
 * config names no currency or names the order's own, converted otherwise. One
 * function for a fee and for a threshold (#172), so an amount an operator writes
 * is read the same way whichever of the two it is.
 */
export function inOrderCurrency(
  ctx: ShippingQuoteContext,
  amountMinor: number,
  currency: string | null,
): Conversion {
  if (!currency || currency.toUpperCase() === ctx.currency.code.toUpperCase()) {
    return { amountMinor, approximate: false };
  }
  return ctx.convert(amountMinor, currency);
}

/**
 * The refusal of a method whose amount has no rate to convert it (#1087): the
 * method is unavailable with the currency named, never compared or charged as a
 * figure in a currency nobody told the reader about.
 */
export function notConvertible(from: string): {
  reasonKey: string;
  reasonParams: { currency: string };
} {
  return { reasonKey: "shipping.rate_not_convertible", reasonParams: { currency: from } };
}
