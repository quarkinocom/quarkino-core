import { beforeAll, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { SEEDED_UNITS } from "../../src/services/inventory/reference-data.js";
import { SEEDED_SERIES } from "../../src/services/numbering/reference-data.js";
import { STOCK_REASONS } from "../../src/services/inventory/reason-registry.js";
import { systemPolicies } from "../../src/services/media/policy-defaults.js";

/**
 * `resetDatabase()` actually empties the database (#533).
 *
 * It truncates a hand-written list of ninety-odd tables and relies on CASCADE to
 * reach the rest. A table added to the schema, left out of the list, and with no
 * foreign key to anything in it, is cleared by neither — its rows leak from one
 * test into the next, and nothing fails until some unrelated test breaks only
 * when run in a particular order.
 *
 * `entry_field_claims` was exactly that: it deliberately has no foreign key to
 * `entries`, because a claim belongs to a translation group rather than to a
 * row, so CASCADE never reached it.
 *
 * Checking the LIST would be the wrong test — most tables are cleared
 * transitively and never appear in it. This checks the property that matters.
 */
describe("resetDatabase leaves no rows behind (#533)", () => {
  beforeAll(async () => resetDatabase());

  it("every table is empty after a reset", async () => {
    // Ask Postgres itself which tables exist, so a new one is covered the day it
    // is created rather than when someone remembers to add it here.
    const tables = await prisma.$queryRawUnsafe<{ tablename: string }[]>(
      `SELECT tablename FROM pg_tables
       WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'
       ORDER BY tablename`,
    );
    expect(tables.length).toBeGreaterThan(80);

    /**
     * Tables that hold an INVARIANT rather than test data, with the row count a
     * clean database must show.
     *
     * `organizations` carries the root organisation, which the migration
     * guarantees always exists — that guarantee is what lets every code path
     * skip the "when there is no organisation" branch (M33 T33.4a). The reset
     * restores it deliberately, so this is an exemption that has to be
     * declared, not a leak that has to be tolerated: the count is asserted
     * exactly, so an extra organisation surviving a reset still fails.
     *
     * `units_of_measure`, `stock_reasons` and `stock_locations` carry the
     * seeded inventory vocabulary (M38 T38.1a, T38.3a), for the same reason:
     * they are written by MIGRATIONS, and a database without them is one where
     * no stock can move at all.
     *
     * `upload_policies` carries the system policies the M36 migration writes
     * (D36.4). They are the rules every upload path resolves, the way the root
     * organisation is the scope every row belongs to — truncating them would
     * leave a database where no upload can be accepted at all, which no real
     * instance ever looks like. Derived from `systemPolicies()` rather than
     * pinned, for the reason the units are: the reset restores exactly that
     * list, so a milestone adding a policy edits one place instead of two, and
     * two milestones each adding one cannot both be right about a number.
     */
    const INVARIANT_ROWS: Record<string, number> = {
      organizations: 1,
      upload_policies: systemPolicies().length,
      // The seeded unit vocabulary (M38 T38.1a). `piece` is written by the
      // migration rather than the seed, because the T38.1b backfill needs
      // something to point at before any seed runs — so an empty
      // `units_of_measure` is a database where no product can be stocked.
      // Derived from the definition rather than pinned, so adding a unit is one edit.
      units_of_measure: SEEDED_UNITS.length,
      // The seeded reason vocabulary and the default stock location (M38
      // T38.3a). Both are restored by the reset for the same reason as the
      // units: the ledger's `stock_location_id` is NOT NULL from its first row,
      // and a movement's reason has to resolve or the write is refused — so a
      // database with neither is one where no stock can move at all.
      stock_reasons: STOCK_REASONS.length,
      stock_locations: 1,
      // The document-numbering series (M40 T40.4a), on the same footing: every
      // fiscal document allocates from one, so an instance with no series
      // cannot issue an invoice at all. Derived from the definition rather than
      // pinned, so declaring a third series is one edit.
      numbering_series: SEEDED_SERIES.length,
      // What the sync wrote them with (M71 T71.11): the reset restores the four
      // above through the reference-data sync, the way an install does, and the
      // sync records one ledger row per row it writes. Derived from the same
      // lists, so a unit added is still one edit.
      reference_data_ledger: SEEDED_UNITS.length + STOCK_REASONS.length + SEEDED_SERIES.length + 1,
    };

    const populated: string[] = [];
    for (const { tablename } of tables) {
      const [row] = await prisma.$queryRawUnsafe<{ n: bigint }[]>(
        `SELECT count(*) AS n FROM "${tablename}"`,
      );
      const n = Number(row?.n ?? 0);
      if (n === (INVARIANT_ROWS[tablename] ?? 0)) continue;
      populated.push(`${tablename} (${n})`);
    }

    expect(
      populated,
      "These tables hold a row count a clean database should not have. Add the table to the " +
        "TRUNCATE list in test/helpers/db.ts — CASCADE does not reach a table with no foreign " +
        "key into it — or, if the rows are an invariant the reset restores on purpose, declare " +
        "the expected count in INVARIANT_ROWS above:\n  " +
        populated.join("\n  "),
    ).toEqual([]);
  });
});
