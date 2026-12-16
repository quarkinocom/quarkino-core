import "dotenv/config";
import { copyFileSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { deploy, drop, prisma, recreate, withClient } from "../../db-check/database.js";
import {
  compareCatalogues,
  describeDifferences,
  readCatalogue,
  type Catalogue,
} from "./catalogue.js";
import { assertSquashDatabase, squashUrls } from "./guard.js";
import { columnSection, objectSection, renderGroups, withChainEnumOrder } from "./raw-section.js";

/**
 * `npm run squash:build` (M73 T73.5, D-004 rule 9): the chain of migrations
 * as one baseline migration, `00000000000000_baseline`.
 *
 *     npm run squash:build -- [--chain prisma/migrations] [--schema prisma/schema]
 *                             [--out node_modules/.cache/squash/migrations] [--keep]
 *
 * The baseline is `prisma migrate diff --from-empty` for the schema, with each
 * enum's labels in the chain's order, then a raw section read from the chain's
 * database through the catalogue: what the schema cannot declare, or declares
 * differently under the same name. No data section: reference rows come from
 * sync, the root organisation from bootstrap, and a backfill rewrote rows a
 * fresh database never has (D-003).
 *
 * It writes nothing until the baseline, applied to an empty database, matches
 * the chain's database in every catalogue class; `squash:verify` then checks
 * it again from scratch, through `migrate deploy`. The output is a folder to
 * replace `prisma/migrations` with (T73.6), never the live folder itself.
 */

export const BASELINE = "00000000000000_baseline";
const REPO = join(import.meta.dirname, "../../..");

export interface BuildOptions {
  chain: string;
  schema: string;
  out: string;
  urls: { a: string; b: string };
  keep?: boolean;
  log?: (line: string) => void;
}

export interface BuildResult {
  path: string;
  sql: string;
  head: string;
  reordered: string[];
  columnOrder: string[];
  statements: number;
}

export class BuildRefused extends Error {}

function header(head: string, reordered: readonly string[]): string {
  return [
    "-- The baseline (M73 T73.5, D-004 rule 9): the database the migrations up to",
    `-- and including ${head} build, as one migration.`,
    "-- Written by `npm run squash:build`; do not edit it. `npm run squash:verify`",
    "-- compares it with the chain it replaces.",
    "--",
    "-- First, what `prisma migrate diff --from-empty` writes for prisma/schema/,",
    ...(reordered.length > 0
      ? [`-- with these enums' labels in the chain's order: ${reordered.join(", ")}.`]
      : []),
    "-- Then the raw section: what the schema cannot declare, read from the chain's",
    "-- database through the catalogue. No data: install writes it (D-003).",
    "",
  ].join("\n");
}

async function catalogueOf(url: string): Promise<Catalogue> {
  return withClient(url, readCatalogue);
}

async function apply(url: string, sql: string): Promise<void> {
  if (sql.trim() === "") return;
  await withClient(url, (client) => client.query(sql));
}

export async function buildBaseline(options: BuildOptions): Promise<BuildResult> {
  const log = options.log ?? console.log;
  const { a, b } = options.urls;
  assertSquashDatabase(a);
  assertSquashDatabase(b);
  const migrations = readdirSync(options.chain, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const head = migrations.at(-1);
  if (!head) throw new BuildRefused(`squash: ${options.chain} holds no migration`);

  try {
    await recreate(a, assertSquashDatabase);
    const chain = await deploy(a, options.chain, assertSquashDatabase);
    if (!chain.ok) {
      throw new BuildRefused(`squash: the chain does not apply: ${chain.failed ?? chain.output}`);
    }
    const catalogue = await catalogueOf(a);

    const diff = prisma(
      ["migrate", "diff", "--from-empty", "--to-schema", options.schema, "--script"],
      b,
    );
    const ordered = withChainEnumOrder(diff, catalogue);
    await recreate(b, assertSquashDatabase);
    await apply(b, ordered.sql);

    const columns = columnSection(catalogue, await catalogueOf(b));
    await apply(b, renderGroups(columns.groups));
    const objects = objectSection(catalogue, await catalogueOf(b));
    const unhandled = [...ordered.unhandled, ...columns.unhandled, ...objects.unhandled];
    if (unhandled.length > 0) {
      throw new BuildRefused(
        `squash: ${unhandled.length} difference(s) the build cannot reproduce:\n  ${unhandled.join("\n  ")}`,
      );
    }
    await apply(b, renderGroups(objects.groups));

    const check = compareCatalogues(catalogue, await catalogueOf(b));
    if (!check.identical) {
      throw new BuildRefused(
        `squash: the baseline does not rebuild the chain's database:\n  ${describeDifferences(check).join("\n  ")}`,
      );
    }

    const groups = [...columns.groups, ...objects.groups];
    const sql = [
      header(head, ordered.reordered),
      ordered.sql.trimEnd(),
      "",
      "-- ─── The raw section ───",
      "",
      renderGroups(groups),
      "",
    ].join("\n");
    const dir = join(options.out, BASELINE);
    mkdirSync(dir, { recursive: true });
    const path = join(dir, "migration.sql");
    writeFileSync(path, sql);
    copyFileSync(
      join(options.chain, "migration_lock.toml"),
      join(options.out, "migration_lock.toml"),
    );
    const statements = groups.reduce((sum, group) => sum + group.statements.length, 0);
    log(
      `squash:build: ${migrations.length} migrations up to ${head} → ${path}\n` +
        `  raw section: ${groups.map((group) => `${group.statements.length} ${group.title.split(":")[0]!.toLowerCase()}`).join(", ")}\n` +
        `  enums in the chain's order: ${ordered.reordered.join(", ") || "none"}\n` +
        `  column order differs from the chain in ${check.columnOrder.length} table(s) (reported, not a difference)`,
    );
    return {
      path,
      sql,
      head,
      reordered: ordered.reordered,
      columnOrder: check.columnOrder,
      statements,
    };
  } finally {
    if (!options.keep) {
      await drop(a, assertSquashDatabase);
      await drop(b, assertSquashDatabase);
    }
  }
}

function option(args: readonly string[], name: string, fallback: string): string {
  const at = args.indexOf(name);
  return at >= 0 && args[at + 1] ? resolve(args[at + 1]!) : fallback;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  try {
    await buildBaseline({
      chain: option(args, "--chain", join(REPO, "prisma/migrations")),
      schema: option(args, "--schema", join(REPO, "prisma/schema")),
      out: option(args, "--out", join(REPO, "node_modules/.cache/squash/migrations")),
      urls: squashUrls(),
      keep: args.includes("--keep"),
    });
  } catch (error) {
    console.error(error instanceof BuildRefused ? error.message : error);
    process.exitCode = 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
