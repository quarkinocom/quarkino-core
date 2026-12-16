import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  databaseName,
  deploy,
  drop,
  recreate,
  withClient,
  withDatabase,
} from "../../scripts/db-check/database.js";
import { pageExamples } from "../helpers/migrations-page.js";

/**
 * `docs/migrations.md`'s SQL, deployed through `prisma migrate deploy` (M73
 * T73.7, and T73.4's condition: the post-1.0 pattern is tested before the page
 * documents it).
 *
 * A `widgets` table with rows, then the page's examples as migrations of their
 * own: the index built `CONCURRENTLY` alone in its file, the constraint that
 * adopts it, the partial index, and the two halves of expand and contract.
 *
 * And how Prisma 7.9.1 applies a file, measured rather than assumed (#1295):
 * statement by statement, so a failure halfway leaves what ran before it, and
 * a file wrapped in BEGIN/COMMIT rolls back whole but reports only the
 * aborted transaction. A Prisma upgrade that changes either fails here.
 */

const REPO = join(import.meta.dirname, "../..");
const base = process.env.DATABASE_URL!;
const url = (suffix: string) => withDatabase(base, `${databaseName(base)}_dbcheck_${suffix}`);
const EXAMPLES = pageExamples();
const sqlOf = (id: string) => EXAMPLES.get(id)!.sql;

const WIDGETS = `CREATE TABLE "widgets" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_at" TIMESTAMP(3),
    CONSTRAINT "widgets_pkey" PRIMARY KEY ("id")
);

INSERT INTO "widgets" ("id", "organization_id", "code", "label")
SELECT 'w' || n, 'org_' || (n % 3), 'code_' || n, 'Widget ' || n FROM generate_series(1, 500) AS n;
`;

let root: string;
beforeAll(() => {
  mkdirSync(join(REPO, "test/tmp"), { recursive: true });
  root = mkdtempSync(join(REPO, "test/tmp/migration-patterns-"));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function folder(name: string, migrations: [string, string][]): string {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "migration_lock.toml"), 'provider = "postgresql"\n');
  for (const [migration, sql] of migrations) {
    mkdirSync(join(dir, migration));
    writeFileSync(join(dir, migration, "migration.sql"), sql);
  }
  return dir;
}

describe("the page's migration patterns, deployed", () => {
  it("builds the unique index CONCURRENTLY, adopts it as a constraint, and runs expand then contract", async () => {
    const database = url("patterns");
    const dir = folder("patterns", [
      ["20261001000000_widgets", WIDGETS],
      ["20261001000100_widgets_code_index", sqlOf("concurrently-index")],
      ["20261001000200_widgets_code_constraint", sqlOf("concurrently-constraint")],
      ["20261001000300_widgets_open_index", sqlOf("partial-index")],
      ["20261001000400_widgets_display_name", sqlOf("expand")],
      ["20261001000500_widgets_drop_label", sqlOf("contract")],
    ]);
    await recreate(database);
    try {
      const result = await deploy(database, dir);
      expect(result.ok, result.output).toBe(true);
      const state = await withClient(database, async (client) => ({
        constraint: (
          await client.query<{ contype: string; valid: boolean }>(
            `SELECT con.contype::text AS contype, x.indisvalid AS valid
               FROM pg_constraint con JOIN pg_index x ON x.indexrelid = con.conindid
              WHERE con.conname = 'widgets_organization_id_code_key'`,
          )
        ).rows,
        partial: (
          await client.query<{ def: string }>(
            "SELECT pg_get_indexdef('widgets_open_idx'::regclass) AS def",
          )
        ).rows[0]!.def,
        columns: (
          await client.query<{ name: string; notnull: boolean }>(
            `SELECT attname AS name, attnotnull AS notnull FROM pg_attribute
              WHERE attrelid = 'widgets'::regclass AND attnum > 0 AND NOT attisdropped
                AND attname IN ('label', 'display_name')`,
          )
        ).rows,
        copied: (
          await client.query<{ n: number }>(
            `SELECT count(*)::int AS n FROM widgets WHERE display_name = 'Widget ' || substr(id, 2)`,
          )
        ).rows[0]!.n,
      }));
      expect(state).toEqual({
        constraint: [{ contype: "u", valid: true }],
        partial: expect.stringMatching(/WHERE \(closed_at IS NULL\)$/),
        columns: [{ name: "display_name", notnull: true }],
        copied: 500,
      });
    } finally {
      await drop(database);
    }
  }, 120_000);

  /** Deploy `body` as a migration after `WIDGETS`, and report what is left behind. */
  async function deployed(suffix: string, body: string) {
    const database = url(suffix);
    await recreate(database);
    try {
      const result = await deploy(
        database,
        folder(suffix, [
          ["20261001000000_widgets", WIDGETS],
          ["20261001000100_probe", body],
        ]),
      );
      const left = await withClient(database, async (client) => ({
        tables: (
          await client.query<{ name: string }>(
            `SELECT relname AS name FROM pg_class WHERE relkind = 'r' AND relname LIKE 'probe%' ORDER BY 1`,
          )
        ).rows.map((row) => row.name),
        indexes: (
          await client.query<{ name: string }>(
            `SELECT relname AS name FROM pg_class WHERE relkind = 'i' AND relname = 'widgets_organization_id_code_key'`,
          )
        ).rows.map((row) => row.name),
        // What `quarkino upgrade` records as the failure's cause (M74 T74.8).
        logs:
          (
            await client.query<{ logs: string | null }>(
              `SELECT logs FROM _prisma_migrations WHERE migration_name = '20261001000100_probe'`,
            )
          ).rows[0]?.logs ?? null,
      }));
      return { ...result, ...left };
    } finally {
      await drop(database);
    }
  }

  it("applies a migration statement by statement: a failure halfway leaves what ran before it (#1295)", async () => {
    const result = await deployed(
      "halfway",
      'CREATE TABLE "probe_a" ("id" TEXT);\nCREATE TABLE "probe_b" ("id" TEXT);\nSELECT 1/0;\n',
    );
    expect([result.ok, result.failed, result.tables]).toEqual([
      false,
      "20261001000100_probe",
      ["probe_a", "probe_b"],
    ]);
    expect(result.output).toMatch(/22012/);
    // The database's own words stay on the migration's row, which the upgrade
    // record reads: the reason #1295 leaves migrations unwrapped.
    expect(result.logs).toMatch(/^ERROR: division by zero$/m);
    // And so CONCURRENTLY beside another statement is not refused, today.
    expect(
      await deployed("beside", `SET lock_timeout = '5s';\n${sqlOf("concurrently-index")}`),
    ).toMatchObject({ ok: true, indexes: ["widgets_organization_id_code_key"] });
  }, 120_000);

  it("rolls a wrapped migration back whole, and reports only the aborted transaction (#1295)", async () => {
    const result = await deployed(
      "wrapped",
      'BEGIN;\nCREATE TABLE "probe_a" ("id" TEXT);\nSELECT 1/0;\nCOMMIT;\n',
    );
    expect([result.ok, result.failed, result.tables]).toEqual([false, "20261001000100_probe", []]);
    expect(result.output).toMatch(/current transaction is aborted/);
    expect(result.output).not.toMatch(/22012/);
    // And the row keeps nothing: an upgrade that failed here could not say why.
    expect(result.logs).toBeNull();
  }, 120_000);

  it("refuses CONCURRENTLY inside BEGIN and COMMIT: why the page keeps it alone in its file", async () => {
    const result = await deployed("inside", `BEGIN;\n${sqlOf("concurrently-index")}COMMIT;\n`);
    expect([result.ok, result.failed, result.indexes]).toEqual([false, "20261001000100_probe", []]);
  }, 120_000);

  it("accepts a comment above the one statement: a comment is not a second statement", async () => {
    const database = url("patternscomment");
    const dir = folder("commented", [
      ["20261001000000_widgets", WIDGETS],
      [
        "20261001000100_widgets_code_index",
        `-- Built concurrently: alone in its migration (docs/migrations.md).\n${sqlOf("concurrently-index")}`,
      ],
    ]);
    await recreate(database);
    try {
      const result = await deploy(database, dir);
      expect(result.ok, result.output).toBe(true);
    } finally {
      await drop(database);
    }
  }, 120_000);
});
