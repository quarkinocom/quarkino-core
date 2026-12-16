// Loaded before the Prisma singleton, so `DATABASE_URL` is in place by the time
// the client is constructed. `prisma.config.ts` does the same for the CLI; a
// command documented in the production checklist has to work when somebody runs
// it, not only under a shell that happens to have exported the URL already.
import "dotenv/config";
import { prisma } from "../src/database/prisma.js";
import {
  auditSeriesPeriod,
  seriesPeriods,
  type SeriesAuditResult,
} from "../src/services/numbering/numbering-audit.js";
import { verifyDocuments } from "../src/services/invoice/integrity.service.js";
import { installProcessComposition } from "../src/modules/composed.js";
import { instanceComposition } from "../src/cli/instance-composition.js";

/**
 * `npm run fiscal:audit` — the two periodic controls over the fiscal archive
 * (M40 T40.4b, T40.2c).
 *
 * 1. **Numbering.** Walk every series-period and account for every number as
 *    issued or voided. An unaccounted number is what an auditor reads as a
 *    deleted invoice, so finding one is a non-zero exit.
 * 2. **Integrity.** Re-hash every stored document under the version it was
 *    issued with and compare. Immutability triggers make the ordinary edit
 *    impossible; this catches what a trigger cannot — a write made with the
 *    trigger disabled, or a restore from a doctored backup.
 *
 *   npm run fiscal:audit                     # both controls, whole archive
 *   npm run fiscal:audit -- --series=invoice # one series
 *   npm run fiscal:audit -- --numbering      # numbering only
 *   npm run fiscal:audit -- --integrity      # integrity only
 *
 * Read-only. There is deliberately no `--fix`: every finding here is either a
 * gap somebody has to explain or evidence of tampering, and a command that
 * quietly repaired either would destroy the only record that it happened.
 */

function argValue(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
}

function reportSeries(result: SeriesAuditResult): void {
  const span = result.first === 0 ? "empty" : `${result.first}..${result.last}`;
  const headline =
    `  ${result.seriesKey} / ${result.periodKey}  ${span}  ` +
    `issued ${result.issued}  voided ${result.voided}`;

  if (result.ok) {
    console.log(`${headline}  OK`);
    return;
  }
  console.log(`${headline}  UNACCOUNTED ${result.unaccounted.length}`);
  // Every one, not a count: "three numbers are missing" is not something an
  // accountant can take to an inspector.
  for (const number of result.unaccounted) {
    console.log(`      ${number} — neither issued nor voided`);
  }
}

async function auditNumbering(only: string | undefined): Promise<boolean> {
  const series = await prisma.numberingSeries.findMany({
    ...(only ? { where: { key: only } } : {}),
    select: { key: true },
    orderBy: { key: "asc" },
  });
  if (series.length === 0) {
    console.log(only ? `[fiscal] no series named "${only}".` : "[fiscal] no numbering series.");
    return only === undefined;
  }

  console.log("[fiscal] numbering");
  let ok = true;
  for (const row of series) {
    // Each PERIOD is audited independently (T40.4b AC4): a yearly-reset series
    // legitimately issues number 1 in every year, and walking them together
    // would report every year after the first as one enormous gap.
    const periods = await seriesPeriods(row.key);
    if (periods.length === 0) {
      console.log(`  ${row.key}  — nothing issued yet`);
      continue;
    }
    for (const period of periods) {
      const result = await auditSeriesPeriod(row.key, period);
      reportSeries(result);
      ok = ok && result.ok;
    }
  }
  return ok;
}

async function auditIntegrity(): Promise<boolean> {
  console.log("[fiscal] integrity");
  const result = await verifyDocuments();
  if (result.ok) {
    console.log(`  ${result.checked} document(s) checked — every digest matches.`);
    return true;
  }
  console.log(`  ${result.checked} document(s) checked — ${result.failed.length} DO NOT MATCH:`);
  for (const row of result.failed) {
    console.log(`      ${row.documentNumber}  stored ${row.storedHash.slice(0, 16)}…`);
    console.log(
      `      ${" ".repeat(row.documentNumber.length)}  actual ${row.computedHash.slice(0, 16)}…`,
    );
  }
  return false;
}

async function main(): Promise<void> {
  // What this instance runs, composed as the app composes it: the registries
  // the services read are the modules' (M76 D76.4).
  installProcessComposition(instanceComposition().composition);
  const wantNumbering = !process.argv.includes("--integrity");
  const wantIntegrity = !process.argv.includes("--numbering");
  const only = argValue("series");

  let ok = true;
  if (wantNumbering) ok = (await auditNumbering(only)) && ok;
  if (wantIntegrity) ok = (await auditIntegrity()) && ok;

  if (!ok) {
    console.error(
      "\n[fiscal] FAILED. An unaccounted number reads as a deleted invoice, and a digest that\n" +
        "         does not match means the stored document is not what was issued. Neither is\n" +
        "         repaired by this command: both are evidence, and both need an explanation\n" +
        "         before anything is written.",
    );
    process.exitCode = 1;
    return;
  }
  console.log("\n[fiscal] OK — every number is accounted for and every document verifies.");
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
