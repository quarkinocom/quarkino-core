// Loaded before the Prisma singleton, so `DATABASE_URL` is in place by the time
// the client is constructed.
import "dotenv/config";
import { prisma } from "../src/database/prisma.js";
import { backfillInvoices } from "../src/services/invoice/backfill.service.js";
import { installProcessComposition } from "../src/modules/composed.js";
import { instanceComposition } from "../src/cli/instance-composition.js";

/**
 * `npm run invoices:backfill` — give every historical order its stored document
 * (M40 T40.2d).
 *
 *   npm run invoices:backfill -- --dry-run          # report only, writes nothing
 *   npm run invoices:backfill -- --dry-run --limit=50
 *   npm run invoices:backfill                       # write
 *
 * **Run the dry run first and read the insufficiency report with the owner.** An
 * order whose frozen snapshot cannot support a faithful document is listed here
 * and skipped — never approximated. A fabricated historical invoice is worse
 * than a missing one: it asserts facts nobody verified, and it is immutable the
 * moment it is written.
 *
 * Numbers are REUSED, never reallocated. A historical invoice keeps the number
 * it was issued with, because it has already been sent to a customer and filed.
 *
 * Idempotent and resumable with no state of its own: the document is the record
 * that an order is done, so a run that dies halfway resumes by skipping what
 * already has one.
 */

function argValue(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
}

async function main(): Promise<void> {
  // What this instance runs, composed as the app composes it: the registries
  // the services read are the modules' (M76 D76.4).
  installProcessComposition(instanceComposition().composition);
  const dryRun = process.argv.includes("--dry-run");
  const limitArg = argValue("limit");
  const limit = limitArg === undefined ? undefined : Number(limitArg);
  if (limit !== undefined && (!Number.isFinite(limit) || limit <= 0)) {
    console.error("[backfill] --limit must be a positive number.");
    process.exitCode = 1;
    return;
  }

  const result = await backfillInvoices({
    dryRun,
    ...(limit === undefined ? {} : { limit }),
  });

  const verb = result.dryRun ? "would issue" : "issued";
  console.log(
    `[backfill] ${result.scanned} order(s) with an invoice number: ` +
      `${verb} ${result.issued}, skipped ${result.skipped} that already had a document.`,
  );

  if (result.insufficient.length > 0) {
    console.log(
      `\n[backfill] ${result.insufficient.length} order(s) CANNOT produce a faithful invoice.\n` +
        "           Nothing was written for these. Each is listed with what it is missing —\n" +
        "           read this with the owner before the real run.",
    );
    for (const row of result.insufficient) {
      console.log(`  ${row.orderNumber}  missing: ${row.missing.join(", ")}`);
    }
  }

  if (result.unparseable.length > 0) {
    console.log(
      `\n[backfill] ${result.unparseable.length} order(s) carry a number this cannot parse.\n` +
        "           Reusing a number means reproducing it exactly, so a format nobody declared\n" +
        "           is reported rather than reinterpreted.",
    );
    for (const row of result.unparseable) {
      console.log(`  ${row.orderNumber}  invoice number: ${row.invoiceNumber}`);
    }
  }

  if (result.dryRun) {
    console.log(
      "\n[backfill] Dry run — nothing was written. Re-run without `--dry-run` once the\n" +
        "           insufficiency report above has been reviewed.",
    );
  }
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
