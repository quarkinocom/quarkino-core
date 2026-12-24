import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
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
import { zoneKeyFrom } from "../../src/services/shipping/shipping-admin.service.js";

/**
 * #222: the migration that gives a shipping zone its key, applied to zones the
 * release before it wrote. Each gets one from its name, two of one name and a
 * name with no latin letter included, and the shop recipe's zones get the keys
 * the recipe gives them today.
 */
const REPO = join(import.meta.dirname, "../..");
const CHAIN = join(REPO, "prisma/migrations");
const MIGRATION = "20270125090000_commerce__shipping_zone_key";
const base = process.env.DATABASE_URL!;
const database = withDatabase(base, `${databaseName(base)}_dbcheck_zonekey`);

let root: string;
beforeAll(() => {
  mkdirSync(join(REPO, "test/tmp"), { recursive: true });
  root = mkdtempSync(join(REPO, "test/tmp/zone-key-"));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function folder(name: string, migrations: readonly string[]): string {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  cpSync(join(CHAIN, "migration_lock.toml"), join(dir, "migration_lock.toml"));
  for (const migration of migrations) {
    cpSync(join(CHAIN, migration), join(dir, migration), { recursive: true });
  }
  return dir;
}

describe("the upgrade of an instance with shipping zones (#222)", () => {
  it("🔴 gives every stored zone a key of its own, from its name", async () => {
    const all = readdirSync(CHAIN, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    const before = all.slice(0, all.indexOf(MIGRATION));
    expect(before.length, "the migration is in the chain").toBeGreaterThan(0);

    const long = "A zone whose name is far longer than any key is allowed to be";
    const names: [string, string][] = [
      ["z1", "European Union"],
      ["z2", "Home country"],
      ["z3", "European Union"],
      ["z4", "تهران"],
      ["z5", "  UK & Ireland!  "],
      ["z6", long],
    ];
    await recreate(database);
    try {
      const first = await deploy(database, folder("before", before));
      expect(first.ok, first.output).toBe(true);
      await withClient(database, async (client) => {
        for (const [index, [id, name]] of names.entries()) {
          await client.query(
            `INSERT INTO "shipping_zones" ("id", "name", "country_codes", "created_at", "updated_at")
             VALUES ($1, $2, '{IT}', now() + make_interval(secs => $3), now())`,
            [id, name, index],
          );
        }
      });

      const second = await deploy(database, folder("after", [...before, MIGRATION]));
      expect(second.ok, second.output).toBe(true);
      await withClient(database, async (client) => {
        const { rows } = await client.query<{ id: string; key: string }>(
          `SELECT "id", "key" FROM "shipping_zones" ORDER BY "id"`,
        );
        expect(Object.fromEntries(rows.map((row) => [row.id, row.key]))).toEqual({
          z1: "european_union",
          z2: "home_country",
          z3: "european_union_z3",
          z4: "zone_z4",
          z5: "uk_ireland",
          // The same rule a new zone's key is written by.
          z6: zoneKeyFrom(long),
        });
        // The version before this one makes a zone without a key while it is still up.
        await client.query(
          `INSERT INTO "shipping_zones" ("id", "name", "country_codes", "updated_at")
           VALUES ('old', 'From the old version', '{IT}', now())`,
        );
      });
    } finally {
      await drop(database);
    }
  });
});
