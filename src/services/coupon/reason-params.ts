import { amountForReader } from "../currency/format-amount.js";

/**
 * A code's refusal names an amount ("spend at least …"). The rules are pure and know neither the
 * shop's currencies nor its language, so a rule hands back `amountMinor` and the service that
 * reports the refusal writes the figure: in the currency of the cart, with its own symbol and
 * decimals, in the reader's language (F-635). A euro sign and two decimals were fixed in the rule.
 */
export async function writeReasonParams(
  params: Record<string, string | number> | undefined,
  currencyCode: string,
): Promise<Record<string, string | number> | undefined> {
  if (!params || typeof params.amountMinor !== "number") return params;
  const { amountMinor, ...rest } = params;
  return { ...rest, amount: await amountForReader(amountMinor, currencyCode) };
}
