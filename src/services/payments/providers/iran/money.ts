/**
 * Rials and tomans, in one place for every Iranian gateway (#157).
 *
 * Both currencies are held with `minorUnit: 0` in this system: neither has a
 * circulating subunit, so `amountMinor` is rials for `IRR` and tomans for
 * `IRT`, and one toman is ten rials. A gateway takes one of the two, and which
 * one is a fact about the gateway, declared once in its file and converted
 * here, never by a `* 10` written next to a request.
 *
 * 🔴 Converting rials to tomans can lose money: 12,345 rials is 1,234.5
 * tomans, which no toman gateway can charge. Rounding would charge the payer
 * for a different amount than the attempt's, and the confirmation would then
 * be refused as a mismatch after the money had moved. So an amount that does
 * not convert exactly is refused BEFORE the gateway is called.
 */

/** The two currencies an Iranian gateway settles. `IRT` (toman) is not an ISO code. */
export const IRANIAN_CURRENCIES: ReadonlySet<string> = new Set(["IRR", "IRT"]);

/** The unit a gateway counts in. */
export type GatewayUnit = "IRR" | "IRT";

export function isIranianCurrency(code: string): boolean {
  return IRANIAN_CURRENCIES.has(code.toUpperCase());
}

/** Rials, from an amount in `IRR` or `IRT` minor units. */
export function toRials(amountMinor: number, currencyCode: string): number {
  return currencyCode.toUpperCase() === "IRT" ? amountMinor * 10 : amountMinor;
}

/**
 * The amount in the gateway's own unit, or `null` where it does not convert
 * exactly (a rial amount that is not a whole number of tomans).
 */
export function toGatewayUnit(
  amountMinor: number,
  currencyCode: string,
  unit: GatewayUnit,
): number | null {
  const rials = toRials(amountMinor, currencyCode);
  if (unit === "IRR") return rials;
  return rials % 10 === 0 ? rials / 10 : null;
}

/**
 * An amount a gateway reported, in its own unit, back in the attempt's
 * currency, or `null` where it does not convert exactly. A gateway that reports
 * 1,234 tomans for an attempt of 12,345 rials did not take the attempt's
 * amount, and `null` is how the caller learns that.
 */
export function fromGatewayUnit(
  amount: number,
  unit: GatewayUnit,
  currencyCode: string,
): number | null {
  if (!Number.isSafeInteger(amount)) return null;
  const rials = unit === "IRT" ? amount * 10 : amount;
  if (currencyCode.toUpperCase() !== "IRT") return rials;
  return rials % 10 === 0 ? rials / 10 : null;
}
