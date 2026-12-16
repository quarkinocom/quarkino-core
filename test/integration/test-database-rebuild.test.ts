import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma, withClient, withDatabase } from "../../scripts/db-check/database.js";
import { provisionTestDatabases } from "../setup/global-setup.js";
import { assertRebuildable } from "../setup/migration-history.js";

/**
 * The test harness rebuilds the database it migrates when that database's
 * history is not a prefix of the folder (M73 T73.6 AC2): the base database
 * unsharded, the template sharded, whose clones follow. On disposable
 * databases and a fixture folder of two migrations, so a "squash" is one
 * folder swapped for another. Their names are off the harness's allowlist on
 * purpose, so each case hands in a guard that admits exactly them; the
 * allowlist itself is `test/unit/migration-history.test.ts`, and the last
 * case here runs the real one.
 *
 * Each case spawns the Prisma CLI up to three times, and one spawn takes about
 * five seconds on the CI runner: the default fifteen passed locally and timed
 * out there (pipeline 7784). So each has the two minutes
 * `migration-patterns.test.ts` gives its own.
 */

const PROBE = `qc_rebuild_${process.pid}`;
const server = process.env.TEST_DATABASE_URL!;
const urlOf = (name: string) => withDatabase(server, name);
const admin = () => withDatabase(server, "postgres");

const root = mkdtempSync(join(tmpdir(), "qc-rebuild-"));
let folder = "";

function writeFolder(migrations: Record<string, string>): string {
  const dir = mkdtempSync(join(root, "migrations-"));
  for (const [name, sql] of Object.entries(migrations)) {
    mkdirSync(join(dir, name));
    writeFileSync(join(dir, name, "migration.sql"), sql);
  }
  writeFileSync(join(dir, "migration_lock.toml"), 'provider = "postgresql"\n');
  return dir;
}

const CHAIN = {
  "20260101000000_first": "CREATE TABLE a (id integer PRIMARY KEY);\n",
  "20260102000000_second": "CREATE TABLE b (id integer PRIMARY KEY);\n",
};
const BASELINE = {
  "00000000000000_baseline":
    "CREATE TABLE a (id integer PRIMARY KEY);\nCREATE TABLE b (id integer PRIMARY KEY);\n",
};

const probeGuard = (name: string) => {
  if (!name.startsWith(PROBE)) throw new Error(`the probe may not drop "${name}"`);
};

function provision(base: string, slots: number[], lines: string[] = []) {
  return provisionTestDatabases({
    url: urlOf(base),
    slots,
    migrations: folder,
    migrate: (url) => void prisma(["migrate", "deploy"], url, folder),
    canDrop: probeGuard,
    log: (line) => lines.push(line),
  });
}

const history = (name: string) =>
  withClient(urlOf(name), async (client) =>
    (
      await client.query<{ name: string }>(
        "SELECT migration_name AS name FROM _prisma_migrations ORDER BY migration_name",
      )
    ).rows.map((row) => row.name),
  );

/** A table only a database that was NOT rebuilt still has. */
const plantSentinel = (name: string) =>
  withClient(urlOf(name), (client) => client.query("CREATE TABLE sentinel (id integer)"));
const hasSentinel = (name: string) =>
  withClient(
    urlOf(name),
    async (client) =>
      (await client.query("SELECT to_regclass('public.sentinel') IS NOT NULL AS present")).rows[0]
        .present as boolean,
  );

async function dropProbes(): Promise<void> {
  const client = new Client({ connectionString: admin() });
  await client.connect();
  try {
    const { rows } = await client.query<{ datname: string }>(
      "SELECT datname FROM pg_database WHERE datname LIKE $1",
      [`${PROBE}%`],
    );
    for (const { datname } of rows) {
      await client.query(`DROP DATABASE IF EXISTS "${datname}" WITH (FORCE)`);
    }
  } finally {
    await client.end();
  }
}

beforeEach(async () => {
  await dropProbes();
  folder = writeFolder(CHAIN);
});

afterAll(async () => {
  await dropProbes();
  rmSync(root, { recursive: true, force: true });
});

describe("unsharded: the base database", () => {
  it("is created and migrated when it does not exist", async () => {
    const result = await provision(PROBE, []);
    expect(result).toEqual({ migrated: PROBE, rebuilt: null });
    expect(await history(PROBE)).toEqual(Object.keys(CHAIN));
  }, 120_000);

  it("is kept when its history is a prefix of the folder", async () => {
    await provision(PROBE, []);
    await plantSentinel(PROBE);
    expect((await provision(PROBE, [])).rebuilt).toBeNull();
    expect(await hasSentinel(PROBE)).toBe(true);
  }, 120_000);

  it("is rebuilt after a squash, once, and says why", async () => {
    await provision(PROBE, []);
    await plantSentinel(PROBE);

    folder = writeFolder(BASELINE);
    const lines: string[] = [];
    const result = await provision(PROBE, [], lines);
    expect(result.rebuilt).toBe("it applied 2 migrations and the folder holds 1");
    expect(lines).toEqual([
      `test database "${PROBE}": its migration history is not a prefix of the folder ` +
        "(it applied 2 migrations and the folder holds 1), so it is rebuilt from the migrations",
    ]);
    expect(await hasSentinel(PROBE)).toBe(false);
    expect(await history(PROBE)).toEqual(["00000000000000_baseline"]);

    const again: string[] = [];
    expect((await provision(PROBE, [], again)).rebuilt).toBeNull();
    expect(again).toEqual([]);
  }, 120_000);

  it("is rebuilt when a migration it applied was edited since", async () => {
    await provision(PROBE, []);
    writeFileSync(
      join(folder, "20260102000000_second", "migration.sql"),
      "CREATE TABLE b (id bigint PRIMARY KEY);\n",
    );
    expect((await provision(PROBE, [])).rebuilt).toBe(
      "20260102000000_second changed after it was applied",
    );
    const type = await withClient(
      urlOf(PROBE),
      async (client) =>
        (
          await client.query(
            "SELECT data_type FROM information_schema.columns WHERE table_name = 'b' AND column_name = 'id'",
          )
        ).rows[0].data_type as string,
    );
    expect(type).toBe("bigint");
  }, 120_000);
});

describe("sharded: the template, and the clones that follow it", () => {
  it("rebuilds the template after a squash and clones the workers from the new one", async () => {
    const base = `${PROBE}_s`;
    await provision(base, [1, 2]);
    await plantSentinel(`${base}_tpl`);

    folder = writeFolder(BASELINE);
    const result = await provision(base, [1, 2]);
    expect(result).toEqual({
      migrated: `${base}_tpl`,
      rebuilt: "it applied 2 migrations and the folder holds 1",
    });
    for (const name of [`${base}_tpl`, `${base}_w1`, `${base}_w2`]) {
      expect(await history(name), name).toEqual(["00000000000000_baseline"]);
      expect(await hasSentinel(name), name).toBe(false);
    }
  }, 120_000);
});

describe("a database off the allowlist", () => {
  it("is refused before anything is dropped, and keeps its data", async () => {
    const name = `${PROBE}_refused`;
    await provision(name, []);
    await plantSentinel(name);

    folder = writeFolder(BASELINE);
    await expect(
      provisionTestDatabases({
        url: urlOf(name),
        slots: [],
        migrations: folder,
        migrate: () => {
          throw new Error("nothing is migrated after a refusal");
        },
        canDrop: assertRebuildable,
        log: () => {},
      }),
    ).rejects.toThrow(`Refusing to drop "${name}"`);
    expect(await hasSentinel(name)).toBe(true);
    expect(await history(name)).toEqual(Object.keys(CHAIN));
  }, 120_000);
});
