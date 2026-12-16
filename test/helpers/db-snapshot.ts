import { prisma } from "./db.js";

/**
 * A whole-database snapshot, for asserting that something wrote NOTHING
 * (M42 T42.2b AC1).
 *
 * ## Why counting rows is the wrong instrument, and this is not
 *
 * The obvious form of "it wrote nothing" is a row count before and after. It
 * has been defeated twice in this project, both times the same way: the
 * forbidden write was an **upsert against a row that already existed**, so the
 * count was identical afterwards and the assertion passed against code that had
 * demonstrably written. A count answers "how many rows are there", and the
 * question is "did anything change".
 *
 * So this snapshots `sum(xmin)` alongside `count(*)`. `xmin` is the id of the
 * transaction that last wrote each row, so it changes on **every INSERT and
 * every UPDATE** — including the upsert-as-update that counting misses. A
 * delete changes the count and the sum together.
 *
 * ## Why it covers EVERY table rather than the ones we expect
 *
 * AC1's failure mode is a preview that writes somewhere nobody thought to look:
 * an audit row, a history entry, a cached lookup, a membership row created by a
 * trigger. There are four triggers in this database and none of them is visible
 * in the application source — `users_enrol_in_root_organization` writes a
 * membership row on every user INSERT, and the two search-vector triggers fire
 * on every entry and term write. A snapshot restricted to the tables the
 * importer "can touch" is a snapshot restricted to the tables somebody
 * remembered, which is exactly the set that will not contain the bug.
 */

export type DatabaseSnapshot = Record<string, { rows: number; writes: string }>;

/**
 * Snapshot every user table's row count and write-transaction fingerprint.
 *
 * One query, not one per table: the suite runs this on both sides of every
 * preview assertion and a per-table round trip over ~130 tables would dominate
 * the test's runtime.
 */
export async function snapshotDatabase(): Promise<DatabaseSnapshot> {
  const tables = await prisma.$queryRaw<{ table_name: string }[]>`
    SELECT table_name
      FROM information_schema.tables
     WHERE table_schema = 'public'
       AND table_type = 'BASE TABLE'
       AND table_name <> '_prisma_migrations'
     ORDER BY table_name
  `;

  // `xmin` is a system column of type xid; ::text::numeric is the portable way
  // to sum it. The sum is a fingerprint rather than a meaningful number — two
  // different states colliding on one sum is possible in principle and needs
  // two rows to change in exactly compensating ways, which no real write does.
  const parts = tables.map(
    ({ table_name: name }) =>
      `SELECT '${name}' AS t, count(*)::bigint AS n, ` +
      `coalesce(sum(xmin::text::numeric), 0)::text AS w FROM "${name}"`,
  );
  if (parts.length === 0) return {};

  const rows = await prisma.$queryRawUnsafe<{ t: string; n: bigint; w: string }[]>(
    parts.join(" UNION ALL "),
  );

  const snapshot: DatabaseSnapshot = {};
  for (const row of rows) snapshot[row.t] = { rows: Number(row.n), writes: row.w };
  return snapshot;
}

/**
 * The tables that differ between two snapshots, named, with what changed.
 *
 * Returns an empty array when nothing wrote. The message names the table and
 * whether rows appeared or existing rows were rewritten, because "something
 * wrote" without a name sends the reader through the whole importer.
 */
export function snapshotDiff(before: DatabaseSnapshot, after: DatabaseSnapshot): string[] {
  const changed: string[] = [];
  for (const table of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const a = before[table];
    const b = after[table];
    if (!a || !b) {
      changed.push(`${table}: table appeared or vanished`);
      continue;
    }
    if (a.rows !== b.rows) {
      changed.push(`${table}: ${a.rows} rows → ${b.rows} rows`);
    } else if (a.writes !== b.writes) {
      // The case a row count cannot see: same number of rows, different
      // transaction ids on them. An upsert that updated rather than inserted.
      changed.push(`${table}: ${a.rows} rows UPDATED in place (xmin moved)`);
    }
  }
  return changed.sort();
}
