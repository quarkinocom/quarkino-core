import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  databaseName,
  deploy,
  diffAgainstSchema,
  drop,
  recreate,
  withDatabase,
} from "../../scripts/db-check/database.js";
import { schemaState } from "../../src/data/schema-state.js";
import { SCHEMA_DIR } from "../../src/data/models/schema-source.js";
import { PrismaClient } from "../../src/generated/prisma/client.js";

/**
 * `db:check`'s database invariants on disposable databases (M73 T73.3): 1, a
 * migration that does not apply to an empty database is named; 2, a schema
 * change without a migration is printed; 3, a migration applied and then
 * deleted from the folder is named, the half `migrate status` misses.
 *
 * Each case gets its own `<this worker's database>_dbcheck_*`, so shards never
 * share one, and drops it after.
 */

const REPO = join(import.meta.dirname, "../..");
const TMP = join(REPO, "test/tmp");
const base = process.env.DATABASE_URL!;
const url = (suffix: string) => withDatabase(base, `${databaseName(base)}_dbcheck_${suffix}`);

let root: string;
beforeAll(() => {
  mkdirSync(TMP, { recursive: true });
  root = mkdtempSync(join(TMP, "db-check-it-"));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A migrations folder of `migrations`, each `[name, sql]`. */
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

async function stateOf(database: string, dir: string) {
  const client = new PrismaClient({ adapter: new PrismaPg({ connectionString: database }) });
  try {
    return await schemaState(client, dir);
  } finally {
    await client.$disconnect();
  }
}

describe("db:check on a database", () => {
  it("names the migration that does not apply to an empty database (invariant 1, AC8)", async () => {
    const database = url("one");
    const dir = folder("one", [
      ["20261001000000_add_probe", 'CREATE TABLE "db_check_probe" ("id" TEXT PRIMARY KEY);\n'],
      ["20261001000100_broken", 'ALTER TABLE "db_check_absent" ADD COLUMN "x" TEXT;\n'],
    ]);
    await recreate(database);
    try {
      const result = await deploy(database, dir);
      expect([result.ok, result.failed]).toEqual([false, "20261001000100_broken"]);
      expect(result.output).toMatch(/db_check_absent/);
    } finally {
      await drop(database);
    }
  });

  it("names a migration applied and then deleted from the folder (invariant 3, AC3)", async () => {
    const database = url("three");
    const dir = folder("three", [
      ["20261001000000_add_probe", 'CREATE TABLE "db_check_probe" ("id" TEXT PRIMARY KEY);\n'],
      ["20261001000100_add_column", 'ALTER TABLE "db_check_probe" ADD COLUMN "x" TEXT;\n'],
    ]);
    await recreate(database);
    try {
      expect((await deploy(database, dir)).ok).toBe(true);
      expect(await stateOf(database, dir)).toEqual({ pending: [], unknown: [], failed: [] });
      rmSync(join(dir, "20261001000100_add_column"), { recursive: true });
      expect(await stateOf(database, dir)).toEqual({
        pending: [],
        unknown: ["20261001000100_add_column"],
        failed: [],
      });
    } finally {
      await drop(database);
    }
  });

  it("refuses a folder it cannot find instead of deploying nothing (T73.7)", async () => {
    // Prisma deploys a folder it cannot find as "no migration found", exit 0,
    // and a relative path used to resolve from the generated config's directory.
    const database = url("nofolder");
    await recreate(database);
    try {
      for (const dir of ["test/tmp/no-such-migrations", join(root, "empty")]) {
        mkdirSync(join(root, "empty"), { recursive: true });
        const result = await deploy(database, dir);
        expect(result.ok, dir).toBe(false);
        expect(result.output).toMatch(/holds no migration folder/);
      }
    } finally {
      await drop(database);
    }
  });

  it("prints what a schema change without a migration would do (invariant 2, AC2)", async () => {
    const database = url("two");
    const schema = join(root, "schema");
    cpSync(SCHEMA_DIR, schema, { recursive: true });
    const file = join(schema, "kernel/settings.prisma");
    writeFileSync(
      file,
      readFileSync(file, "utf8").replace(
        /^model FeatureFlag \{\n/m,
        'model FeatureFlag {\n  dbCheckProbe String? @map("db_check_probe")\n',
      ),
    );
    await recreate(database);
    try {
      expect((await deploy(database)).ok).toBe(true);
      expect(diffAgainstSchema(database)).toMatch(
        /ALTER COLUMN "requires_entitlement" DROP DEFAULT/,
      );
      expect(diffAgainstSchema(database, schema)).toMatch(
        /ALTER TABLE "feature_flags" ADD COLUMN\s+"db_check_probe" TEXT/,
      );
    } finally {
      await drop(database);
    }
  }, 120_000);
});
