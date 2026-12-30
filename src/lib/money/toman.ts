/**
 * The toman, which a shop may keep its prices in and ISO 4217 does not know.
 *
 * One toman is ten rials, and both are held with no minor unit. The rule is
 * stated here once, for the gateways that count in rials and for whatever is
 * read by a machine that takes ISO codes alone.
 */
const TOMAN = "IRT";

export function isToman(currencyCode: string): boolean {
  return currencyCode.toUpperCase() === TOMAN;
}

/** Rials, from an amount in `IRR` or `IRT` minor units. */
export function toRials(amountMinor: number, currencyCode: string): number {
  return isToman(currencyCode) ? amountMinor * 10 : amountMinor;
}

/** The same money under an ISO 4217 code: tomans as rials, everything else as it is. */
export function inIsoCurrency<
  T extends { amountMinor: number; currency: { code: string; minorUnit: number } },
>(price: T): { amountMinor: number; currency: { code: string; minorUnit: number } } {
  const { code, minorUnit } = price.currency;
  return isToman(code)
    ? { amountMinor: toRials(price.amountMinor, code), currency: { code: "IRR", minorUnit } }
    : { amountMinor: price.amountMinor, currency: { code, minorUnit } };
}
