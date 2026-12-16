import "dotenv/config";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { deploy, drop, recreate, withClient } from "../../db-check/database.js";
import {
  compareCatalogues,
  describeDifferences,
  readCatalogue,
  type CatalogueComparison,
} from "./catalogue.js";
import { pgDump } from "./dump.js";
import { assertSquashDatabase, squashUrls } from "./guard.js";
import { compareDumps, normaliseDump, statementCount } from "./normalise.js";
import {
  COUNTED_ONLY,
  referenceFindings,
  referenceMeasures,
  runReferenceSide,
} from "./reference.js";

/**
 * `npm run squash:verify` (M73 T73.5): the chain's database (A) and the
 * baseline's (B), each built from nothing through `migrate deploy`, compared
 * three ways. Exits non-zero on ANY difference, and prints it.
 *
 *     npm run squash:verify -- [--chain prisma/migrations]
 *                              [--baseline node_modules/.cache/squash/migrations]
 *                              [--dump [--container <name>]] [--no-reference] [--keep]
 *
 * 1. The catalogue, class by class, by name AND definition, with each class's
 *    count measured on both sides and printed (AC4). A column in another
 *    position is reported as its own line and is not a difference (AC10).
 * 2. With `--dump`, `pg_dump --schema-only` of both, normalised: the evidence
 *    for a merge request, run in the Postgres container.
 * 3. The reference data an install writes (`reference.ts`).
 */

const REPO = join(import.meta.dirname, "../../..");

export interface VerifyOptions {
  chain: string;
  baseline: string;
  urls: { a: string; b: string };
  dump?: { container?: string } | false;
  reference?: boolean;
  keep?: boolean;
  log?: (line: string) => void;
}

export interface VerifyReport {
  identical: boolean;
  serverVersion: string;
  schema: CatalogueComparison;
  dump: { differences: string[]; measured: string } | null;
  reference: { differences: string[]; measured: string } | null;
}

export class VerifyRefused extends Error {}

/** A database built from nothing by one folder of migrations. */
export async function buildDatabase(url: string, migrations: string): Promise<void> {
  await recreate(url, assertSquashDatabase);
  const result = await deploy(url, migrations, assertSquashDatabase);
  if (!result.ok) {
    throw new VerifyRefused(
      `squash: ${migrations} does not apply: ${result.failed ?? result.output}`,
    );
  }
}

export async function compareSchemas(a: string, b: string): Promise<CatalogueComparison> {
  return compareCatalogues(await withClient(a, readCatalogue), await withClient(b, readCatalogue));
}

export function renderReport(report: VerifyReport, urls: { a: string; b: string }): string {
  const name = (url: string) => new URL(url).pathname.slice(1);
  const rows = report.schema.classes.map(
    (entry) =>
      `  ${entry.class.padEnd(20)} ${String(entry.a).padStart(6)} ${String(entry.b).padStart(6)}  ${entry.a === entry.b ? "=" : "≠"}`,
  );
  const differences = describeDifferences(report.schema);
  return [
    `squash:verify — A: ${name(urls.a)} (the chain), B: ${name(urls.b)} (the baseline), Postgres ${report.serverVersion}`,
    "",
    `  ${"class".padEnd(20)} ${"A".padStart(6)} ${"B".padStart(6)}`,
    ...rows,
    "",
    differences.length === 0
      ? "catalogue: identical"
      : `catalogue: ${differences.length} difference(s)\n  ${differences.join("\n  ")}`,
    `column order: ${report.schema.columnOrder.length} table(s) hold the same columns in another order (not a difference)${report.schema.columnOrder.length > 0 ? `: ${report.schema.columnOrder.join(", ")}` : ""}`,
    report.dump === null
      ? "pg_dump: not run (pass --dump)"
      : report.dump.differences.length === 0
        ? `pg_dump: identical once normalised (${report.dump.measured})`
        : `pg_dump: ${report.dump.differences.length} difference(s) (${report.dump.measured})\n  ${report.dump.differences.join("\n  ")}`,
    report.reference === null
      ? "reference data: not compared (--no-reference)"
      : `reference data: ${report.reference.differences.length === 0 ? "identical" : `${report.reference.differences.length} difference(s)`} (${report.reference.measured})` +
        `\n  compared by row count only, as bootstrap writes them with fresh ids and times: ${COUNTED_ONLY.join("; ")}` +
        report.reference.differences.map((line) => `\n  ${line}`).join(""),
    "",
    report.identical ? "squash:verify: IDENTICAL" : "squash:verify: DIFFERENT",
  ].join("\n");
}

export async function verifySquash(options: VerifyOptions): Promise<VerifyReport> {
  const log = options.log ?? console.log;
  const { a, b } = options.urls;
  assertSquashDatabase(a);
  assertSquashDatabase(b);
  try {
    await buildDatabase(a, options.chain);
    await buildDatabase(b, options.baseline);
    const serverVersion = await withClient(a, async (client) => {
      const { rows } = await client.query<{ server_version: string }>("SHOW server_version");
      return rows[0]!.server_version;
    });
    const schema = await compareSchemas(a, b);
    let dump: VerifyReport["dump"] = null;
    if (options.dump) {
      const left = normaliseDump(pgDump(a, options.dump.container));
      const right = normaliseDump(pgDump(b, options.dump.container));
      dump = {
        differences: compareDumps(left, right),
        measured: `${statementCount(left)} statements on A, ${statementCount(right)} on B`,
      };
    }
    let reference: VerifyReport["reference"] = null;
    if (options.reference !== false) {
      const left = runReferenceSide(a);
      const right = runReferenceSide(b);
      reference = {
        differences: referenceFindings(left, right),
        measured: referenceMeasures(left, right),
      };
    }
    const report: VerifyReport = {
      identical:
        schema.identical &&
        (dump?.differences.length ?? 0) === 0 &&
        (reference?.differences.length ?? 0) === 0,
      serverVersion,
      schema,
      dump,
      reference,
    };
    log(renderReport(report, options.urls));
    return report;
  } finally {
    if (!options.keep) {
      await drop(a, assertSquashDatabase);
      await drop(b, assertSquashDatabase);
    }
  }
}

function option(args: readonly string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  try {
    const container = option(args, "--container");
    const report = await verifySquash({
      chain: resolve(option(args, "--chain") ?? join(REPO, "prisma/migrations")),
      baseline: resolve(
        option(args, "--baseline") ?? join(REPO, "node_modules/.cache/squash/migrations"),
      ),
      urls: squashUrls(),
      dump: args.includes("--dump") ? (container ? { container } : {}) : false,
      reference: !args.includes("--no-reference"),
      keep: args.includes("--keep"),
    });
    if (!report.identical) process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof VerifyRefused ? error.message : error);
    process.exitCode = 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
