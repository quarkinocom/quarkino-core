import { logger } from "../../lib/logger.js";
import {
  findWalletMismatches,
  type WalletMismatch,
} from "../../repositories/wallet/wallet.repository.js";
import { notify } from "../notifications/notify.js";

/**
 * The ledger's audit (M80 T80.3): for every wallet, the stored balance is the
 * sum of its entries and is what its last entry says it left.
 *
 * A write no longer proves the first half each time: it checks the counter
 * against one entry, and sums only when they disagree. That is what keeps a
 * charge fast on a wallet in use, and it is why the whole comparison is made
 * here instead, for every wallet, on a schedule.
 *
 * A mismatch is reported and changes nothing. Which of the two numbers is
 * wrong is not something a job can know, and freezing a wallet on its own
 * authority would turn one wrong number into a person who cannot pay. The
 * write path already refuses to move money across a counter its last entry
 * does not explain.
 */

export interface ReconciliationReport {
  mismatched: number;
  /** The first of them, for the alert and the log. */
  wallets: readonly WalletMismatch[];
}

/** How many mismatches one run names. More than this is one problem, not many. */
const NAMED = 50;

export async function reconcileWallets(now: Date = new Date()): Promise<ReconciliationReport> {
  const wallets = await findWalletMismatches(NAMED);
  const report: ReconciliationReport = { mismatched: wallets.length, wallets };
  if (wallets.length === 0) return report;

  logger.error({ wallets }, "wallet reconciliation found balances the ledger does not explain");
  await notify(
    "wallet.reconciliation_mismatch",
    {
      count: String(wallets.length),
      wallets: wallets
        .map(
          (w) =>
            `${w.walletId}: stored ${w.balanceMinor}, ledger ${w.ledgerMinor}` +
            (w.lastEntryMinor === null ? "" : `, last entry ${w.lastEntryMinor}`),
        )
        .join("; "),
    },
    // Once a day for one set of wallets: the job runs daily, and a mismatch
    // that is still there tomorrow is worth saying again tomorrow.
    {
      dedupeKey: `wallet-reconcile:${now.toISOString().slice(0, 10)}:${wallets
        .map((w) => w.walletId)
        .join(",")
        .slice(0, 120)}`,
    },
  );
  return report;
}
