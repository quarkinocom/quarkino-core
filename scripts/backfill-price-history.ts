// Loaded before the Prisma singleton, so `DATABASE_URL` is in place by the time
// the client is constructed.
import "dotenv/config";
import { prisma } from "../src/database/prisma.js";
import { backfillOpeningBars } from "../src/services/catalog/price-history-backfill.service.js";
import { installProcessComposition } from "../src/modules/composed.js";
import { instanceComposition } from "../src/cli/instance-composition.js";

/**
 * `npm run prices:backfill` — give every currently priced entry today's opening
 * bar, so its series starts now rather than whenever somebody next edits it
 * (M55 T55.1c).
 *
 *   npm run prices:backfill -- --dry-run      # report only, writes nothing
 *   npm run prices:backfill                   # write
 *
 * **Run this once, on the deploy that introduces price history.** A price series
 * cannot be backfilled — the old amount was overwritten in place — so the day
 * this runs is the first day the shop has any history at all.
 *
 * Safe to run again, and safe to have forgotten: a bar that already exists is
 * left exactly as it is, because it rests on something that was really observed
 * and this does not. The worst case of a second run is that it writes nothing.
 */

async function main(): Promise<void> {
  // What this instance runs, composed as the app composes it: the registries
  // the services read are the modules' (M76 D76.4).
  installProcessComposition(instanceComposition().composition);
  const dryRun = process.argv.includes("--dry-run");
  const result = await backfillOpeningBars({ dryRun });

  const verb = result.dryRun ? "would open" : "opened";
  console.log(
    `[prices] ${result.day}: scanned ${result.scanned} public price(s), ` +
      `${verb} ${result.written} bar(s), left ${result.skipped} that already existed.`,
  );

  if (result.unpriceable > 0) {
    console.log(
      `[prices] ${result.unpriceable} price(s) name a currency this shop has no row for.\n` +
        "         Nothing was written for these; they have no rate to be read at.",
    );
  }

  if (result.dryRun) {
    console.log(
      "\n[prices] Dry run — nothing was written. Re-run without `--dry-run` to open them.",
    );
  }
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
