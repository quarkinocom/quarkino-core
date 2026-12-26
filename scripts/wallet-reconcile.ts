import { prisma } from "../src/database/prisma.js";
import { findWalletMismatches } from "../src/repositories/wallet/wallet.repository.js";
import { correctWallets } from "../src/services/wallet/reconciliation.service.js";
import { installProcessComposition } from "../src/modules/composed.js";
import { instanceComposition } from "../src/cli/instance-composition.js";

/**
 * `npm run wallet:reconcile`: does every wallet's balance agree with its ledger?
 * (#348)
 *
 * Read-only unless `--correct` is passed, as `inventory:reconcile` is and for
 * its reason: the drift is the evidence of whatever caused it.
 *
 *   npm run wallet:reconcile              # report, up to 1000 wallets
 *   npm run wallet:reconcile -- --correct # and set each balance to its ledger's sum
 */
async function main(): Promise<void> {
  installProcessComposition(instanceComposition().composition);
  if (process.argv.includes("--correct")) {
    const corrected = await correctWallets();
    for (const row of corrected) {
      console.log(`  ${row.walletId}  ${row.fromMinor} -> ${row.toMinor}`);
    }
    console.log(`[wallet] ${corrected.length} balance(s) set to what the ledger says.`);
    return;
  }

  const drifted = await findWalletMismatches(1000);
  if (drifted.length === 0) {
    console.log("[wallet] every balance agrees with its ledger.");
    return;
  }
  console.log(`[wallet] ${drifted.length} balance(s) disagree with the ledger:`);
  for (const row of drifted) {
    console.log(`  ${row.walletId}  stored ${row.balanceMinor}  ledger ${row.ledgerMinor}`);
  }
  console.log(
    "\n[wallet] Nothing was changed. Such a wallet refuses every write. Find out why first,\n" +
      "         then re-run with `-- --correct`.",
  );
  // A non-zero exit so a scheduled invocation is visibly not-green.
  process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error("[wallet] failed:", error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
