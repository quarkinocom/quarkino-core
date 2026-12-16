import {
  defineAccountMergeStep,
  mergeBlocked,
  type MergeStepNote,
} from "../../modules/kernel/public/accounts.js";
import { moveBalanceForMergeInTx } from "../../repositories/wallet/wallet.repository.js";
import { autoWalletCode } from "./wallet.service.js";

/**
 * What a merge of two accounts does with money (M81 T81.12, D81.10).
 *
 * For each wallet of the absorbed account, its whole balance moves to the
 * survivor's default wallet of the same currency, as a pair of ledger entries
 * (`account_merge_out`, `account_merge_in`) under one key. A balance changes
 * only through the ledger, here as everywhere (`docs/wallet.md`), so the sum
 * of the two accounts' balances before is the survivor's after, per currency,
 * and both ledgers still explain their balances.
 *
 * - The wallets themselves stay the absorbed account's, at zero, with their
 *   history: nothing in a ledger is re-pointed.
 * - **Deposits follow the money.** A top-up of the absorbed account is moved
 *   to the wallet its balance went to: one still being paid then credits the
 *   survivor, and one the store later reports refunded is taken back from the
 *   balance that holds its credit, not from an empty wallet nobody owns.
 * - An ACTIVE hold, or a FROZEN wallet, on the absorbed account's side stops
 *   the merge (`account.merge_blocked`, reasons `wallet_hold` and
 *   `wallet_frozen`): see `moveBalanceForMergeInTx`. A frozen wallet of the
 *   survivor does not, since a credit still lands in one.
 * - Where the survivor has no wallet of a currency, it is given one, as a new
 *   account is.
 *
 * The step runs whether or not the wallet feature is on: a balance held while
 * it was on is still the person's.
 */
export const walletBalancesMergeStep = defineAccountMergeStep({
  key: "wallet.balances",
  order: 500,
  async run(tx, { fromUserId, intoUserId }): Promise<MergeStepNote | void> {
    const theirs = await tx.wallet.findMany({
      where: { ownerUserId: fromUserId },
      orderBy: { id: "asc" },
    });
    if (theirs.length === 0) return;
    const mine = await tx.wallet.findMany({
      where: { ownerUserId: intoUserId },
      orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }, { id: "asc" }],
    });

    const moved: Record<string, number> = {};
    for (const wallet of theirs) {
      let target = mine.find((own) => own.currencyCode === wallet.currencyCode);
      if (!target) {
        target = await tx.wallet.create({
          data: {
            ownerType: "USER",
            ownerUserId: intoUserId,
            currencyCode: wallet.currencyCode,
            code: autoWalletCode(wallet.currencyCode),
            title: wallet.title,
            purpose: wallet.purpose,
            isDefault: true,
          },
        });
        mine.push(target);
      }
      const result = await moveBalanceForMergeInTx(tx, {
        fromWalletId: wallet.id,
        toWalletId: target.id,
        // One per absorbed wallet: an account is absorbed once, so a wallet's
        // balance leaves it for this reason once.
        mergeKey: `account-merge:${wallet.id}`,
      });
      if (result.blocked) throw mergeBlocked(result.blocked);
      await tx.walletDeposit.updateMany({
        where: { walletId: wallet.id },
        data: { walletId: target.id },
      });
      if (result.amountMinor > 0) {
        moved[wallet.currencyCode] = (moved[wallet.currencyCode] ?? 0) + result.amountMinor;
      }
    }
    const currencies = Object.keys(moved).sort();
    if (currencies.length === 0) return;
    return {
      balancesMoved: currencies.map((currency) => `${currency}:${moved[currency]}`),
    };
  },
});
