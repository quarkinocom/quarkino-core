import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The database's migrations against this build's, both ways (M71 T71.10).
 *
 * Its own file since M73 T73.3, so `db:check` (invariant 3) asks the same
 * question install and upgrade ask without loading either. `install.ts`
 * re-exports it.
 */

/** The migrations this build ships: `prisma/migrations`, beside `src/` and `dist/` alike. */
export const MIGRATIONS_DIR = fileURLToPath(new URL("../../prisma/migrations", import.meta.url));

/**
 * All it needs of a client: a raw read of `_prisma_migrations`. A Prisma
 * client is one; so is preflight's read-only `pg` connection (M74 T74.7).
 */
export interface RawQuery {
  $queryRaw<T>(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<T>;
}

export interface SchemaState {
  /** In this build, not applied: the deploy has not migrated. */
  pending: string[];
  /** Applied, not in this build: the database is newer than the code. */
  unknown: string[];
  /** Started and never finished: a migration failed halfway. */
  failed: string[];
}

/** The migrations this build ships: every folder holding a `migration.sql`. */
export function shippedMigrations(dir: string = MIGRATIONS_DIR): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(dir, entry.name, "migration.sql")))
    .map((entry) => entry.name)
    .sort();
}

/**
 * The schema against the build, both ways. `migrate status` compares one way
 * only: a migration applied and then removed from the code is missed, and it
 * is the half that says the code is older than its database.
 */
export async function schemaState(
  client: RawQuery,
  dir: string = MIGRATIONS_DIR,
): Promise<SchemaState> {
  const shipped = shippedMigrations(dir);
  const rows = await client.$queryRaw<
    Array<{ name: string; finished: boolean; rolledBack: boolean }>
  >`SELECT migration_name AS name, finished_at IS NOT NULL AS finished,
           rolled_back_at IS NOT NULL AS "rolledBack"
      FROM _prisma_migrations`;
  const applied = new Set(rows.filter((row) => row.finished && !row.rolledBack).map((r) => r.name));
  return {
    pending: shipped.filter((name) => !applied.has(name)),
    unknown: [...applied].filter((name) => !shipped.includes(name)).sort(),
    failed: rows
      .filter((row) => !row.finished && !row.rolledBack)
      .map((row) => row.name)
      .sort(),
  };
}

/** Throw unless the database is exactly at this build's migrations. */
export async function assertSchemaCurrent(
  client: RawQuery,
  dir: string = MIGRATIONS_DIR,
): Promise<void> {
  const state = await schemaState(client, dir);
  const problems = [
    ...state.failed.map((name) => `${name} failed halfway; resolve it before anything else`),
    ...state.pending.map((name) => `${name} is not applied`),
    ...state.unknown.map((name) => `${name} is applied, and this build does not have it`),
  ];
  if (problems.length === 0) return;
  const advice =
    state.unknown.length > 0
      ? "The database is newer than this build: deploy the release that migrated it."
      : "Run `quarkino upgrade`, which applies them.";
  throw new Error([advice, ...problems.map((problem) => `  ${problem}`)].join("\n"));
}

/** A database behind this build: the process that found it does not start (M74 T74.8). */
export class SchemaBehindError extends Error {
  constructor(readonly state: SchemaState) {
    const failed = state.failed.map(
      (name) => `  ${name} failed halfway: resolve it first (docs/migrations.md)`,
    );
    const pending = state.pending.map((name) => `  ${name} is not applied`);
    super(
      ["the database is behind this image: run `quarkino upgrade`", ...failed, ...pending].join(
        "\n",
      ),
    );
    this.name = "SchemaBehindError";
  }
}

/**
 * The API's and the worker's first read (M74 T74.8), before anything reads
 * stored data: one query, both ways by name, never `migrate status`.
 *
 * - A migration pending or failed: the database is behind this image, and
 *   the process refuses to start, naming it.
 * - A migration this build does not have: the database is ahead, which is a
 *   rollback to the previous image (D-005 §6, #1149 AC8). The process starts,
 *   saying so: a release's migrations are readable by the release before it.
 */
export async function checkSchemaAtBoot(
  client: RawQuery,
  log: { warn(object: object, message: string): void },
  dir: string = MIGRATIONS_DIR,
): Promise<SchemaState> {
  const state = await schemaState(client, dir);
  if (state.failed.length > 0 || state.pending.length > 0) throw new SchemaBehindError(state);
  if (state.unknown.length > 0) {
    log.warn(
      { unknown: state.unknown },
      `schema ahead of code by ${state.unknown.length} (rollback mode)`,
    );
  }
  return state;
}
