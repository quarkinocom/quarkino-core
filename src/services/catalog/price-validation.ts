import { MONEY_AMOUNT_MAX, MONEY_TOO_LARGE_KEY } from "../../lib/money/amount-ceiling.js";
import { ValidationError } from "../../utils/app-error.js";

/**
 * What a price may be (M29 T29.9).
 *
 * Two rules, both of which the codebase used to break silently:
 *
 *  - **A price is a non-negative integer number of minor units.** `19.99` in a
 *    minor-unit field is not a price, it is a bug that would be truncated or
 *    floated somewhere downstream.
 *  - **A struck-through price is never lower than the price.** Today
 *    `compare_at < price` simply yields `onSale: false` and the author never
 *    learns their sale is invisible. It is now a 422 with the field named.
 *
 * The `EntryPrice` table carries the same two rules as CHECK constraints, so
 * no writer can create the state even by going around this function.
 */

export const PRICE_FIELD = "price_cents";
export const COMPARE_AT_FIELD = "compare_at_cents";

/** Field errors for one price pair; empty when both are acceptable. */
export function validatePriceAmounts(
  amount: unknown,
  compareAt: unknown,
  keys: { amount: string; compareAt: string } = {
    amount: "amountMinor",
    compareAt: "compareAtMinor",
  },
): Record<string, string> {
  const errors: Record<string, string> = {};
  const check = (value: unknown, key: string): number | null => {
    if (value === undefined || value === null) return null;
    if (typeof value !== "number" || !Number.isFinite(value)) {
      errors[key] = "price.not_a_number";
      return null;
    }
    if (!Number.isInteger(value)) {
      errors[key] = "price.not_integer";
      return null;
    }
    if (value < 0) {
      errors[key] = "price.negative";
      return null;
    }
    // The column is a 32-bit integer (B2): past it the write was a 500.
    if (value > MONEY_AMOUNT_MAX) {
      errors[key] = MONEY_TOO_LARGE_KEY;
      return null;
    }
    return value;
  };

  const amountMinor = check(amount, keys.amount);
  const compareAtMinor = check(compareAt, keys.compareAt);
  if (amountMinor !== null && compareAtMinor !== null && compareAtMinor < amountMinor) {
    errors[keys.compareAt] = "price.compare_at_below_price";
  }
  return errors;
}

/** Throw 422 unless the pair is valid. */
export function assertPriceAmounts(
  amount: unknown,
  compareAt: unknown,
  keys?: { amount: string; compareAt: string },
): void {
  const errors = validatePriceAmounts(amount, compareAt, keys);
  if (Object.keys(errors).length > 0) throw new ValidationError(errors);
}

/**
 * A price and the list it is filed under must agree on the currency (#868).
 *
 * The resolver selects a list by `(group, currency)` — see
 * `findApplicablePriceLists` — so a USD row inside an EUR list is not a price
 * that applies rarely, it is a price that applies **never**. Nothing in the
 * database says otherwise: `price_list_id` is a foreign key and the FK is
 * satisfied, which is why the write succeeded and nobody looked.
 *
 * It is a predicate rather than a thrower because its two callers report in
 * different dialects — the admin endpoint throws a 422 naming the field, the
 * price importer files a cell error against the `priceList` column and carries
 * on collecting the rest of the row's problems. What must not differ is the
 * rule, so the rule is here and the reporting is theirs.
 *
 * 🔴 The row's currency is compared, NOT the list's activity or window. A list
 * that is inactive or whose window has not opened is unreachable **for now, by
 * design** — `isActive`, `validFrom` and `validTo` exist so a list can be
 * prepared before it applies, and authoring its prices is exactly what an
 * operator does while it is off. A currency mismatch is unreachable for good:
 * no toggle rescues it, and the only repairs are deleting the row or changing
 * the currency of a list that other rows depend on.
 */
export function priceListHoldsCurrency(
  list: { currencyCode: string },
  currencyCode: string,
): boolean {
  return list.currencyCode === currencyCode;
}

/** Throw 422 naming `priceListId` unless the list holds this currency. */
export function assertPriceListHoldsCurrency(
  list: { currencyCode: string },
  currencyCode: string,
): void {
  if (priceListHoldsCurrency(list, currencyCode)) return;
  throw new ValidationError(
    { priceListId: "price.list_currency_mismatch" },
    {
      messageKey: "price.list_currency_mismatch",
      params: { list: list.currencyCode, currency: currencyCode },
    },
  );
}

/**
 * The guard on an entry write. Applies to any entry that carries the base price
 * fields at all, so a CMS-only instance (whose entries have neither) is
 * untouched.
 */
export function assertEntryPriceFieldsValid(data: Record<string, unknown> | undefined): void {
  if (!data) return;
  if (!(PRICE_FIELD in data) && !(COMPARE_AT_FIELD in data)) return;
  assertPriceAmounts(data[PRICE_FIELD], data[COMPARE_AT_FIELD], {
    amount: PRICE_FIELD,
    compareAt: COMPARE_AT_FIELD,
  });
}
