import {
  MONEY_AMOUNT_MAX,
  assertMoneyFits,
  fitsMoneyAmount,
} from "../../lib/money/amount-ceiling.js";

/**
 * Where an amount stops (M81 T81.10).
 *
 * Every amount the wallet stores (an entry, a hold, a deposit, a product's
 * credit and price, a balance) is a signed 32-bit column of a currency's minor
 * units, so none of them can pass 2,147,483,647. The database refuses the
 * write that would, and until 2.0.0 that refusal was the only one: the person
 * was answered with a 500, the answer given for a defect (T81.1 ran it).
 *
 * The limit itself is `src/lib/money/amount-ceiling.ts`'s, shared with the shop's money (B2).
 * It is asked before the write, so the answer has a
 * key. Widening the columns is its own work (IDEA-81.1): it rewrites the
 * ledger's largest tables.
 */
export const WALLET_AMOUNT_MAX = MONEY_AMOUNT_MAX;

/** Whether the columns hold it. Says nothing of its sign: that is `wallet.invalid_amount`'s. */
export function fitsWalletAmount(amountMinor: number): boolean {
  return fitsMoneyAmount(amountMinor);
}

/**
 * Refuse an amount the columns cannot hold, or a balance an amount would
 * leave that they cannot: 422 `wallet.amount_too_large`, on the field the
 * caller sent it in.
 */
export function assertWalletAmountFits(amountMinor: number, field = "amountMinor"): void {
  assertMoneyFits(amountMinor, field, "wallet.amount_too_large");
}
