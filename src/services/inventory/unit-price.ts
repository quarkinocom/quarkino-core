import { divideRound, type MoneyCurrency, type MoneyRounding } from "../../lib/money/money.js";

/**
 * What a quantity of a unit COSTS (M38 T38.1c).
 *
 * A unit carries `priceQuantity` — the precedent's `fee_unit` — saying how many
 * of its declared measure the resolved price buys. "12.00 per 1000 g" is
 * `amountMinor = 1200`, `priceQuantity = 1000`; 250 g of it is 3.00. An
 * implicit unit has `priceQuantity = 1`, so the price is simply the price and
 * nothing about a one-of-one shop changes.
 *
 * ## The rounding rule, decided once and stated here
 *
 * ```text
 *   lineTotalMinor = round( amountMinor × quantity ÷ priceQuantity )
 * ```
 *
 * **Rounded ONCE, at the line total, in the currency's own rounding mode** —
 * never per unit and never again downstream.
 *
 * Rounding per unit and then multiplying is the mistake worth naming: 100 g of
 * something priced 12.00 per 1000 g is 1.20 either way, but 3 × 0.335 rounds to
 * 3 × 0.34 = 1.02 per-unit against 1.005 → 1.01 at the total, and the shop's
 * own arithmetic then disagrees with the customer's. The tax layer and the
 * discount layer both round at their own documented points afterwards; this one
 * is the first, and it is the only one that turns a quantity into money.
 *
 * The arithmetic is BigInt for the same reason the quantity conversions are:
 * `amountMinor × quantity` overflows a double long before it overflows an int64,
 * and a price that is quietly wrong above some threshold is worse than one that
 * refuses.
 */

/** The rounding a currency asks for; `HALF_UP` when it does not say. */
export function roundingOf(currency: Pick<MoneyCurrency, "roundingMode">): MoneyRounding {
  return currency.roundingMode ?? "HALF_UP";
}

/**
 * The money a quantity of one unit comes to, in minor units of `currency`.
 *
 * `quantity` is an integer in the unit of measure's smallest declared increment
 * (D38.1) and `priceQuantity` is expressed in that same increment, so the two
 * are directly comparable and no unit conversion happens here.
 */
export function lineTotalMinor(
  amountMinor: number,
  quantity: number,
  priceQuantity: number,
  currency: Pick<MoneyCurrency, "roundingMode">,
): number {
  if (!Number.isSafeInteger(quantity) || quantity < 0) {
    throw new Error(`Quantity must be a non-negative integer, got ${quantity}.`);
  }
  if (!Number.isSafeInteger(priceQuantity) || priceQuantity <= 0) {
    throw new Error(`priceQuantity must be a positive integer, got ${priceQuantity}.`);
  }
  const total = divideRound(
    BigInt(amountMinor) * BigInt(quantity),
    BigInt(priceQuantity),
    roundingOf(currency),
  );
  return Number(total);
}
