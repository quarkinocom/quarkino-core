import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";

/**
 * Whether a test database's migration history is still a prefix of the
 * folder, and what the harness may drop when it is not (M73 T73.6).
 *
 * `migrate deploy` applies what the folder holds and the database has not
 * recorded. It cannot bring back a database whose history the folder no longer
 * contains: after a squash, every developer's test database holds 296 applied
 * migrations the folder has replaced with one baseline, and deploying the
 * baseline onto it fails on the first `CREATE TABLE`. Nor does it notice a
 * migration file edited after it was applied, since it compares names only,
 * so a test database can run for weeks on a version of a migration the
 * repository no longer has. And the second squash (M75 T75.2) keeps the
 * baseline's NAME, so only the checksum tells an old baseline from a new one.
 *
 * So the history is compared by name AND checksum, and a database whose
 * history is not a prefix is rebuilt: dropped, created, deployed. Only a test
 * database: the drop is refused for any name off `REBUILDABLE_DATABASES`.
 */

/** A migration as `migrate deploy` sees it: the folder's name, and Prisma's checksum of the file. */
export interface Migration {
  name: string;
  checksum: string;
}

/** A row of `_prisma_migrations` that was not rolled back. */
export interface AppliedMigration extends Migration {
  finished: boolean;
}

/**
 * The folder's migrations in the order `migrate deploy` applies them, by name.
 * Prisma's checksum is the sha256 of `migration.sql` as it is on disk.
 */
export function folderMigrations(dir: string): Migration[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(dir, entry.name, "migration.sql")))
    .map((entry) => entry.name)
    .sort()
    .map((name) => ({
      name,
      checksum: createHash("sha256")
        .update(readFileSync(join(dir, name, "migration.sql")))
        .digest("hex"),
    }));
}

/** What the database recorded, in name order. Empty when it has no history table. */
export async function appliedMigrations(url: string): Promise<AppliedMigration[]> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const { rows: table } = await client.query<{ present: boolean }>(
      "SELECT to_regclass('public._prisma_migrations') IS NOT NULL AS present",
    );
    if (!table[0]?.present) return [];
    const { rows } = await client.query<AppliedMigration>(
      `SELECT migration_name AS name, checksum, finished_at IS NOT NULL AS finished
         FROM _prisma_migrations
        WHERE rolled_back_at IS NULL
        ORDER BY migration_name`,
    );
    return rows;
  } finally {
    await client.end();
  }
}

/**
 * Why `applied` is not a prefix of `folder`, or null when it is: every
 * recorded migration finished, is the folder's migration at the same position,
 * and has the same checksum.
 */
export function historyMismatch(
  applied: readonly AppliedMigration[],
  folder: readonly Migration[],
): string | null {
  const failed = applied.find((row) => !row.finished);
  if (failed) return `${failed.name} failed and was never rolled back`;
  if (applied.length > folder.length) {
    return `it applied ${applied.length} migrations and the folder holds ${folder.length}`;
  }
  const names = new Set(folder.map((migration) => migration.name));
  for (const [index, row] of applied.entries()) {
    const expected = folder[index]!;
    if (row.name === expected.name) {
      if (row.checksum !== expected.checksum) return `${row.name} changed after it was applied`;
      continue;
    }
    return names.has(row.name)
      ? `it lacks ${expected.name}, which comes before ${row.name} in the folder`
      : `it applied ${row.name}, which the folder no longer holds`;
  }
  return null;
}

/**
 * 🔒 The only databases the harness drops: the suite's own, `quarkino_core_test`
 * (the checkout and CI), and a worktree's, `qc_wt<N>_test`
 * (`scripts/worktree/new.sh`), each with its template `_tpl` and its worker
 * clones `_w<N>`. A list, not a pattern over whatever `TEST_DATABASE_URL`
 * says: pointed at `quarkino_core` by mistake, the suite would otherwise drop
 * the development database the first time its history looked stale.
 */
export const REBUILDABLE_DATABASES =
  /^(?:quarkino_core_test|qc_wt[1-9][0-9]*_test)(?:_tpl|_w[1-9][0-9]*)?$/;

export type RebuildGuard = (name: string) => void;

export const assertRebuildable: RebuildGuard = (name) => {
  if (!REBUILDABLE_DATABASES.test(name)) {
    throw new Error(
      `Refusing to drop "${name}": the test harness drops only its own databases ` +
        "(quarkino_core_test or a worktree's qc_wt<N>_test, with their _tpl and _w<N> clones). " +
        "Point TEST_DATABASE_URL at one of those.",
    );
  }
};
