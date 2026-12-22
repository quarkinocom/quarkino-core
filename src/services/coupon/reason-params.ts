import { Money } from "../../lib/money/money.js";
import { findCurrency } from "../currency/currency.service.js";
import { getDefaultLocale } from "../i18n/locale-settings.js";

/**
 * A code's refusal names an amount ("spend at least …"). The rules are pure and know neither the
 * shop's currencies nor its language, so a rule hands back `amountMinor` and the service that
 * reports the refusal writes the figure: in the currency of the cart, with its own symbol and
 * decimals, in the shop's language (F-635). A euro sign and two decimals were fixed in the rule.
 */
export async function writeReasonParams(
  params: Record<string, string | number> | undefined,
  currencyCode: string,
): Promise<Record<string, string | number> | undefined> {
  if (!params || typeof params.amountMinor !== "number") return params;
  const { amountMinor, ...rest } = params;
  const currency = (await findCurrency(currencyCode)) ?? {
    code: currencyCode,
    minorUnit: 2,
    symbol: currencyCode,
  };
  return { ...rest, amount: Money.of(amountMinor, currency).format(await getDefaultLocale()) };
}
