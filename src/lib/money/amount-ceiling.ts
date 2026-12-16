import { ValidationError } from "../../utils/app-error.js";

/**
 * Where an amount of money stops.
 *
 * Every money column (an order's subtotal, shipping and total, a line's price,
 * an authored price, a shipping rate, a wallet entry) is a signed 32-bit integer
 * of a currency's minor units, so none can hold more than 2,147,483,647. A Rial
 * amount gets there. The database refuses the write that would pass it, and
 * until B2 that refusal was the only one: the person was answered with a 500,
 * the answer given for a defect.
 *
 * The limit is stated here and asked before the write, so the refusal has a
 * key: 422 `money.amount_too_large`, on the field the caller sent it in where
 * there is one. The wallet's own `wallet.amount_too_large` is the same check
 * with its own words (`src/services/wallet/amount-ceiling.ts`). Widening the
 * columns is its own work: it rewrites the ledger's and the orders' largest
 * tables.
 */
export const MONEY_AMOUNT_MAX = 2_147_483_647;

export const MONEY_TOO_LARGE_KEY = "money.amount_too_large";

/** Whether the columns hold it. Says nothing of its sign. */
export function fitsMoneyAmount(amountMinor: number): boolean {
  return amountMinor <= MONEY_AMOUNT_MAX;
}

/** Refuse an amount the columns cannot hold: 422, on `field` when it is given. */
export function assertMoneyFits(
  amountMinor: number,
  field?: string,
  messageKey: string = MONEY_TOO_LARGE_KEY,
): void {
  if (fitsMoneyAmount(amountMinor)) return;
  throw new ValidationError(field === undefined ? {} : { [field]: messageKey }, { messageKey });
}
