import { findLatestExchangeRate } from "../../repositories/currency/currency.repository.js";
import { getDefaultCurrency, isActiveCurrency } from "../currency/currency.service.js";

/**
 * The shop's default currency code, or `null` when it has configured none —
 * the same tolerance `quoteShipping` shows, and for the same reason.
 */
export async function shopDefaultCurrencyCode(): Promise<string | null> {
  return (await getDefaultCurrency().catch(() => null))?.code ?? null;
}

/** Whether an exchange rate from `code` to the shop's default is in effect now. */
export async function rateToDefaultExists(code: string, defaultCode: string): Promise<boolean> {
  if (code === defaultCode) return true;
  return (await findLatestExchangeRate(code, defaultCode, new Date())) !== null;
}

/**
 * 🔴 #851's other half — the rates ALREADY stored unquotable (§6.6).
 *
 * The guard above stops new ones and does nothing about a rate a shop stored
 * before it existed. The same three answers were on the table as for #904's
 * tax classes, and the same one was taken: publish the disagreement where an
 * operator already looks, beside the field it is about. Refusing to serve such
 * a rate would take a shipping option away from a live shop with no warning,
 * and refusing an unrelated edit punishes whoever opens the row next.
 *
 * Named `currencyQuotable` rather than `currencyResolved`: the currency may
 * resolve perfectly well and still have no rate to the default, which is the
 * commoner and the more expensive of the two failures.
 */
export async function currencyQuotableFor(currencyCode: string): Promise<boolean> {
  const defaultCode = await shopDefaultCurrencyCode();
  // No registry, no disagreement to report: the quote falls back to EUR and
  // this flag would be an alarm about a decision nobody has made yet.
  if (defaultCode === null) return true;
  const code = currencyCode.trim().toUpperCase();
  if (code === defaultCode) return true;
  return (await isActiveCurrency(code)) && (await rateToDefaultExists(code, defaultCode));
}

/** `currencyQuotableFor`, once per distinct code: a page of rates shares a handful. */
export async function quotableCurrencies(
  codes: readonly string[],
): Promise<ReadonlyMap<string, boolean>> {
  const quotable = new Map<string, boolean>();
  for (const code of new Set(codes)) quotable.set(code, await currencyQuotableFor(code));
  return quotable;
}
