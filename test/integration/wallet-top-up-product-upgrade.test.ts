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

/**
 * The upgrade of an instance that already sells top-up products (M81 T81.9
 * AC11): the migration that gives a product a title, a price in a currency of
 * its own, a visibility and a second way of being sold, applied to rows the
 * release before it wrote.
 *
 * The repository's own chain is deployed up to the migration before it, the
 * rows are written in the shape that chain has, and then the migration itself
 * is deployed, by `prisma migrate deploy`, from the file an instance runs.
 * What the upgraded rows then DO is held where the app runs
 * (`test/endpoint/wallet/top-up-by-payment.test.ts`, AC11): this is what the
 * SQL leaves, that is what such a row sells as.
 */

const REPO = join(import.meta.dirname, "../..");
const CHAIN = join(REPO, "prisma/migrations");
const MIGRATION = "20261012143257_wallet__top_up_product_price_and_payment";
const base = process.env.DATABASE_URL!;
const database = withDatabase(base, `${databaseName(base)}_dbcheck_topupupgrade`);

let root: string;
beforeAll(() => {
  mkdirSync(join(REPO, "test/tmp"), { recursive: true });
  root = mkdtempSync(join(REPO, "test/tmp/top-up-upgrade-"));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** The chain's folders, in the order they are applied. */
const chain = () =>
  readdirSync(CHAIN, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

function folder(name: string, migrations: readonly string[]): string {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  cpSync(join(CHAIN, "migration_lock.toml"), join(dir, "migration_lock.toml"));
  for (const migration of migrations) {
    cpSync(join(CHAIN, migration), join(dir, migration), { recursive: true });
  }
  return dir;
}

describe("the upgrade of an instance with top-up products (T81.9 AC11)", () => {
  it("AC11 — each product has its currency for the price's, `listed`, its key for a title, and the store it had", async () => {
    const all = chain();
    const at = all.indexOf(MIGRATION);
    expect(at, "the migration is in the chain").toBeGreaterThan(0);
    const before = all.slice(0, at);

    await recreate(database);
    try {
      const first = await deploy(database, folder("before", before));
      expect(first.ok, first.output).toBe(true);

      await withClient(database, (client) =>
        client.query(
          `INSERT INTO "wallet_top_up_products"
             ("id", "key", "credit_minor", "price_minor", "currency_code",
              "provider_key", "provider_product_id", "sort_order", "enabled", "updated_at")
           VALUES
             ('p1', 'coins_100', 10000, 9900, 'EUR', 'cafebazaar', 'sku.coins.100', 1, true, now()),
             ('p2', 'tokens_5', 5, 120000, 'IRT', 'probe_store', 'sku.tokens.5', 2, false, now())`,
        ),
      );

      const second = await deploy(database, folder("after", [...before, MIGRATION]));
      expect(second.ok, second.output).toBe(true);

      const state = await withClient(database, async (client) => ({
        rows: (
          await client.query(
            `SELECT "key", "title", "description", "credit_minor", "price_minor",
                    "currency_code", "price_currency_code", "visibility", "sold_by_payment",
                    "provider_key", "provider_product_id", "enabled"
               FROM "wallet_top_up_products" ORDER BY "key"`,
          )
        ).rows,
        // A product created from here on has to say both: the defaults the
        // backfill needed are gone, and the columns are required.
        columns: (
          await client.query<{ name: string; notnull: boolean; hasdefault: boolean }>(
            `SELECT attname AS name, attnotnull AS notnull, atthasdef AS hasdefault
               FROM pg_attribute
              WHERE attrelid = 'wallet_top_up_products'::regclass AND attnum > 0
                AND attname IN ('title', 'price_currency_code', 'provider_key',
                                'provider_product_id', 'visibility', 'sold_by_payment')
              ORDER BY attname`,
          )
        ).rows,
        deposit: (
          await client.query<{ name: string; notnull: boolean }>(
            `SELECT attname AS name, attnotnull AS notnull FROM pg_attribute
              WHERE attrelid = 'wallet_deposits'::regclass
                AND attname IN ('price_minor', 'price_currency_code') ORDER BY attname`,
          )
        ).rows,
      }));

      expect(state.rows).toEqual([
        {
          key: "coins_100",
          title: "coins_100",
          description: null,
          credit_minor: 10000,
          price_minor: 9900,
          currency_code: "EUR",
          price_currency_code: "EUR",
          visibility: "listed",
          sold_by_payment: false,
          provider_key: "cafebazaar",
          provider_product_id: "sku.coins.100",
          enabled: true,
        },
        {
          key: "tokens_5",
          title: "tokens_5",
          description: null,
          credit_minor: 5,
          price_minor: 120000,
          currency_code: "IRT",
          price_currency_code: "IRT",
          visibility: "listed",
          sold_by_payment: false,
          provider_key: "probe_store",
          provider_product_id: "sku.tokens.5",
          enabled: false,
        },
      ]);
      expect(state.columns).toEqual([
        { name: "price_currency_code", notnull: true, hasdefault: false },
        { name: "provider_key", notnull: false, hasdefault: false },
        { name: "provider_product_id", notnull: false, hasdefault: false },
        { name: "sold_by_payment", notnull: true, hasdefault: true },
        { name: "title", notnull: true, hasdefault: false },
        { name: "visibility", notnull: true, hasdefault: true },
      ]);
      expect(state.deposit).toEqual([
        { name: "price_currency_code", notnull: false },
        { name: "price_minor", notnull: false },
      ]);
    } finally {
      await drop(database);
    }
  }, 180_000);
});
