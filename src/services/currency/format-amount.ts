import { Money } from "../../lib/money/money.js";
import { findCurrency } from "./currency.service.js";

/**
 * An amount given to `notify()`, stated as `EUR 12.50`: the code, then the figure in the currency's own
 * decimals (`JPY 1250`, `TND 1.250`). It is a fact, not what a person reads: `render/reader.ts` writes it
 * with the currency's symbol and the copy's digits, and the inbox's `data` keeps it as it is here. A message used to divide by 100 whatever the currency, so a yen amount
 * read a hundred times too small (F-518). A currency the shop does not list is written with two
 * decimals, which is what the messages did before.
 */
export async function formatAmountForMessage(
  amountMinor: number,
  currencyCode: string,
): Promise<string> {
  return `${currencyCode.toUpperCase()} ${await formatPlainAmount(amountMinor, currencyCode)}`;
}

/** The figure alone, in the currency's own decimals: `12.50`, `1250`, `1.250`. */
export async function formatPlainAmount(
  amountMinor: number,
  currencyCode: string,
): Promise<string> {
  const currency = (await findCurrency(currencyCode)) ?? {
    code: currencyCode.toUpperCase(),
    minorUnit: 2,
  };
  return Money.of(amountMinor, currency).toDecimalString();
}
