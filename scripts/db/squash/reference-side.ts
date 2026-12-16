import "dotenv/config";
import { writeFileSync } from "node:fs";
import { bootstrapInstance } from "../../../src/data/bootstrap/bootstrap.js";
import { canonical } from "../../../src/data/reference/ledger.js";
import { prisma } from "../../../src/database/prisma.js";
import { installProcessComposition } from "../../../src/modules/composed.js";
import { firstPartyComposition } from "../../../src/modules/first-party-units.js";
import {
  KERNEL_TABLES,
  MODULE_TABLES,
  snapshotTables,
  type Snapshot,
} from "../../../test/helpers/reference-parity.js";
import { shippedSettings } from "../../../test/helpers/shipped-settings.js";
import { assertSquashDatabase } from "./guard.js";

/**
 * One side of the squash's reference comparison (M73 T73.5), run in a process
 * of its own with `DATABASE_URL` set to that side's database: bootstrap and
 * the settings it reads go through the process's client, and its caches must
 * not carry one side's rows into the other.
 *
 * It snapshots the reference tables as the migrations left them, empties
 * EVERY table unless `--keep-rows`, installs (bootstrap, which syncs every
 * first-party module), and snapshots again. Emptying is what makes the second
 * snapshot the sync's own rows rather than the chain's adopted ones (AC7);
 * `--keep-rows` exists for the test that shows it.
 *
 * Writes its result as JSON to the file `--out` names, for `reference.ts` to
 * read: a large write to a pipe does not survive `process.exit`. An entry
 * point only: it runs when imported.
 */

/** The owner bootstrap creates on both sides; `.invalid` never delivers. */
const OWNER = "owner@squash.invalid";
/** Settings holding an asset id: a different id in every database for the same placeholder. */
const IMAGE_SETTINGS = ["favicon", "logo", "og_image"];

async function snapshot(keys: string[]): Promise<Snapshot> {
  const out = await snapshotTables(prisma, { ...KERNEL_TABLES, ...MODULE_TABLES }, keys);
  for (const key of IMAGE_SETTINGS) {
    const row = out.settings?.[key];
    if (!row || typeof row.value !== "string") continue;
    const asset = await prisma.asset.findUnique({
      where: { id: row.value },
      select: { checksum: true },
    });
    row.value = `asset:${asset?.checksum ?? "missing"}`;
  }
  return out;
}

async function tables(): Promise<string[]> {
  const rows = await prisma.$queryRawUnsafe<{ name: string }[]>(
    `SELECT relname AS name FROM pg_class
      WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p')
        AND relname <> '_prisma_migrations'
      ORDER BY relname`,
  );
  return rows.map((row) => row.name);
}

async function main(): Promise<void> {
  // What bootstrap writes reads the units' models (a change's history, M76
  // D76.4): it installs every first-party module, so it runs in their
  // composition, as `quarkino install` runs in its own.
  installProcessComposition(firstPartyComposition());
  // 🔒 It empties every table: the squash's guard, before the first query,
  // against the parent's DATABASE_URL, since this process's is the side's.
  assertSquashDatabase(process.env.DATABASE_URL ?? "", {
    DATABASE_URL: process.env.SQUASH_PARENT_DATABASE_URL,
  });
  const keys = (await shippedSettings()).map((setting) => setting.key);
  const before = await snapshot(keys);
  const names = await tables();
  const quoted = names.map((name) => `"${name}"`).join(", ");
  if (!process.argv.includes("--keep-rows")) {
    // TRUNCATE fires no row trigger, so the root organisation and the
    // append-only ledgers go too, as on the empty database the baseline builds.
    await prisma.$executeRawUnsafe(`TRUNCATE ${quoted} CASCADE`);
  }
  await bootstrapInstance(
    prisma,
    { owner: { email: OWNER } },
    { modules: "all", version: "squash" },
  );
  const after = await snapshot(keys);
  const counted = await prisma.$queryRawUnsafe<{ name: string; rows: number }[]>(
    names
      .map((name) => `SELECT '${name}' AS name, count(*)::int AS rows FROM "${name}"`)
      .join(" UNION ALL "),
  );
  const counts = Object.fromEntries(counted.map((row) => [row.name, row.rows]));
  const at = process.argv.indexOf("--out");
  const out = at >= 0 ? process.argv[at + 1] : undefined;
  if (!out) throw new Error("reference-side: --out <file> is required");
  writeFileSync(out, canonical({ before, after, counts }));
}

try {
  await main();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
process.exit();
