// Loaded before the Prisma singleton, so `DATABASE_URL` is in place by the time
// the client is constructed.
import "dotenv/config";
import { prisma } from "../src/database/prisma.js";
import { listDueErasures } from "../src/services/privacy/deferred-erasure.service.js";
import { runDeferredErasureSweep } from "../src/services/privacy/deferred-erasure-sweep.service.js";
import { installProcessComposition } from "../src/modules/composed.js";
import { instanceComposition } from "../src/cli/instance-composition.js";

/**
 * `npm run privacy:discharge-erasures` — carry out the erasures a retention
 * obligation postponed (M40, GDPR Art. 17).
 *
 *   npm run privacy:discharge-erasures -- --dry-run   # what is due, writes nothing
 *   npm run privacy:discharge-erasures                # carry them out
 *
 * This is the ONLY path that deletes a fiscal document, and it does so only
 * when the legal basis for keeping it has expired — on the date recorded when
 * the request was made, never on today's setting value.
 *
 * The worker runs the same service every six hours (`deferred-erasure` in the
 * kernel's schedules, B8), so this is for an operator who wants a run now or a
 * look at what is due. An obligation that comes due and is never executed is the
 * failure the pending record exists to prevent: the person asked, we said "not
 * yet", and "not yet" quietly became "never".
 */
async function main(): Promise<void> {
  // What this instance runs, composed as the app composes it: the registries
  // the services read are the modules' (M76 D76.4).
  installProcessComposition(instanceComposition().composition);
  const dryRun = process.argv.includes("--dry-run");
  const due = await listDueErasures();

  if (due.length === 0) {
    console.log("[erasure] nothing due.");
    return;
  }

  console.log(`[erasure] ${due.length} postponed erasure(s) are now due:`);
  for (const request of due) {
    console.log(
      `  ${request.documentNumber}  requested ${request.requestedAt.toISOString().slice(0, 10)}` +
        `  due ${request.executableAt.toISOString().slice(0, 10)}`,
    );
  }

  if (dryRun) {
    console.log("\n[erasure] Dry run — nothing was deleted.");
    return;
  }

  const result = await runDeferredErasureSweep();
  console.log(
    `\n[erasure] discharged ${result.discharged} of ${result.due}: ` +
      `${result.documentNumbers.join(", ") || "—"}`,
  );
  if (result.discharged < result.due) {
    // Not an error: an obligation does not expire because a run failed, and the
    // next run tries again. But it is worth an operator's attention.
    console.log(
      `[erasure] ${result.due - result.discharged} could not be discharged and stay pending — ` +
        "see the log for why.",
    );
  }
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
