import { prisma } from "../src/database/prisma.js";
import { reconcileStock } from "../src/services/inventory/reconcile.js";
import { installProcessComposition } from "../src/modules/composed.js";
import { instanceComposition } from "../src/cli/instance-composition.js";

/**
 * `npm run inventory:reconcile` — does the stock figure agree with the ledger?
 * (M38 T38.3c)
 *
 * Read-only unless `--correct` is passed, and that asymmetry is the point: a
 * reconciler that silently fixes what it finds destroys the evidence of the bug
 * that caused the drift. The default answers the question; correcting it is a
 * second, deliberate decision.
 *
 *   npm run inventory:reconcile              # report
 *   npm run inventory:reconcile -- --correct # and write compensating movements
 */
async function main(): Promise<void> {
  // What this instance runs, composed as the app composes it: the registries
  // the services read are the modules' (M76 D76.4).
  installProcessComposition(instanceComposition().composition);
  const correct = process.argv.includes("--correct");
  const result = await reconcileStock({ correct });

  if (result.drifted.length === 0) {
    console.log(`[reconcile] ${result.checked} unit(s) checked — no drift.`);
    return;
  }

  console.log(
    `[reconcile] ${result.checked} unit(s) checked — ${result.drifted.length} disagree with the ledger:`,
  );
  for (const row of result.drifted) {
    console.log(
      `  ${row.code ?? row.productUnitId}  cached ${row.cached}  ledger ${row.ledger}  ` +
        `drift ${row.drift > 0 ? "+" : ""}${row.drift}`,
    );
  }

  if (!correct) {
    console.log(
      "\n[reconcile] Nothing was changed. Re-run with `-- --correct` to write a compensating\n" +
        "            movement for each, once you know WHY they drifted — the drift is evidence,\n" +
        "            and correcting it first throws that evidence away.",
    );
    // A non-zero exit so a scheduled invocation is visibly not-green.
    process.exitCode = 1;
    return;
  }
  console.log(`\n[reconcile] ${result.corrected} compensating movement(s) written.`);
}

main()
  .catch((error) => {
    console.error("[reconcile] failed:", error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
