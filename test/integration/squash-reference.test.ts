import { afterAll, describe, expect, it } from "vitest";
import { drop, withClient } from "../../scripts/db-check/database.js";
import { assertSquashDatabase, squashUrls } from "../../scripts/db/squash/guard.js";
import { referenceFindings, runReferenceSide } from "../../scripts/db/squash/reference.js";
import { buildDatabase } from "../../scripts/db/squash/verify.js";
import { MIGRATIONS_DIR } from "../../src/data/schema-state.js";
import { composeFirstParty } from "../helpers/composition.js";

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * The squash's reference comparison on the real chain (M73 T73.5 AC3, AC7,
 * AC8). The chain's database gets one reference row the migrations could have
 * inserted and install does not write: a stock reason, inserted the way
 * `20260830160000_opening_balances` inserts `opening_balance`. That is AC3's
 * "one reference row removed from sync's definitions", seen from the side
 * that can be changed without editing the code.
 */

const urls = squashUrls({
  SQUASH_DATABASE_URL: process.env.DATABASE_URL,
  DATABASE_URL: process.env.DATABASE_URL,
});
const PROBE = `INSERT INTO "stock_reasons" ("id", "kind", "key", "name", "is_system", "is_active", "sort_order", "updated_at")
VALUES ('sr_squash_probe', 'stock_in', 'squash_probe', 'Squash probe', true, true, 99, CURRENT_TIMESTAMP)`;
const LOST =
  "reference: stockReasons/squash_probe: the chain inserted it, and install does not write it";

async function chainWithProbe(): Promise<void> {
  await buildDatabase(urls.a, MIGRATIONS_DIR);
  await withClient(urls.a, (client) => client.query(PROBE));
}

afterAll(async () => {
  await drop(urls.a, assertSquashDatabase);
});

describe("the reference comparison (T73.5)", () => {
  it("names a row the chain inserted and install does not write, by table and key (AC3)", async () => {
    await chainWithProbe();
    const side = runReferenceSide(urls.a);
    expect(side.before.stockReasons?.squash_probe).toBeDefined();
    expect(side.after.stockReasons?.squash_probe).toBeUndefined();
    // The same side on both: only the chain half can find anything.
    expect(referenceFindings(side, side)).toEqual([LOST]);
  }, 180_000);

  it("adopts the row instead, and finds nothing, when the chain's rows are kept (AC7)", async () => {
    await chainWithProbe();
    const side = runReferenceSide(urls.a, { keepRows: true });
    expect(side.after.stockReasons?.squash_probe).toBeDefined();
    expect(referenceFindings(side, side)).toEqual([]);
  }, 180_000);

  it("installs every first-party module, whatever QUARKINO_MODULES holds (AC8)", async () => {
    await buildDatabase(urls.a, MIGRATIONS_DIR);
    const side = runReferenceSide(urls.a, {
      env: { ...process.env, QUARKINO_MODULES: "content" },
    });
    // Rows only commerce contributes.
    expect(Object.keys(side.after.currencies ?? {}).length).toBeGreaterThan(0);
    expect(Object.keys(side.after.orderStates ?? {}).length).toBeGreaterThan(0);
    expect(side.counts.instance_bootstrap).toBe(1);
  }, 180_000);
});
