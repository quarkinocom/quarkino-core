import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import pg from "pg";

/**
 * The invariants that need a database (M73 T73.3): 1, the migrations apply to
 * an empty one; 2, what they build is what the schema says; 3, the database
 * and the folder agree both ways; and 8's foreign keys, read off the
 * catalogue.
 *
 * One database, created for the run and dropped after it. Invariant 2 diffs
 * THAT database against the schema rather than asking Prisma to rebuild the
 * chain in a shadow database: the comparison is the same, the run is one
 * database shorter, and nothing is handed to Prisma that it would reset.
 */

const REPO = join(import.meta.dirname, "../..");

/**
 * 🔒 The only databases `db:check` will create, migrate and drop (AC10). A
 * suffix, so a worktree's and CI's differ, and never a name somebody works in.
 */
export const DISPOSABLE = /_dbcheck(?:_[a-z0-9]+)?$/;

export function databaseName(url: string): string {
  return decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
}

export function withDatabase(url: string, name: string): string {
  const next = new URL(url);
  next.pathname = `/${encodeURIComponent(name)}`;
  return next.toString();
}

/**
 * Refuse, before any connection, a database that is not disposable by name,
 * or that is the one `DATABASE_URL` names (the development database, on a
 * developer's machine).
 */
export function assertDisposable(url: string, env: NodeJS.ProcessEnv = process.env): void {
  const name = databaseName(url);
  if (!/^[A-Za-z0-9_]+$/.test(name)) {
    throw new Error(`db:check: refusing "${name}": not a plain database name`);
  }
  if (env.DATABASE_URL && databaseName(env.DATABASE_URL) === name) {
    throw new Error(`db:check: refusing "${name}": it is DATABASE_URL's database`);
  }
  if (!DISPOSABLE.test(name)) {
    throw new Error(
      `db:check: refusing "${name}": db:check drops and recreates its database, so it only ` +
        "uses one whose name ends in `_dbcheck`",
    );
  }
}

/**
 * The run's database: `DB_CHECK_DATABASE_URL`, or `<database>_dbcheck` on the
 * server of `TEST_DATABASE_URL` (CI's) or else `DATABASE_URL` (a checkout's),
 * so a worktree, a checkout and CI each get their own.
 */
export function checkDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  if (env.DB_CHECK_DATABASE_URL) return env.DB_CHECK_DATABASE_URL;
  const base = env.TEST_DATABASE_URL ?? env.DATABASE_URL;
  if (!base) {
    throw new Error("db:check: set TEST_DATABASE_URL or DATABASE_URL — it never skips");
  }
  const url = new URL(base);
  url.search = "";
  return withDatabase(url.toString(), `${databaseName(base)}_dbcheck`);
}

async function onServer<T>(url: string, run: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: withDatabase(url, "postgres") });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

/**
 * A tool's refusal of a database it may not drop: db:check's is
 * {@link assertDisposable}, the squash's its own (M73 T73.5 AC5).
 */
export type DatabaseGuard = (url: string) => void;

/** Drop (if there) and create the run's database. Guarded first, every time. */
export async function recreate(
  url: string,
  guard: DatabaseGuard = assertDisposable,
): Promise<void> {
  guard(url);
  const name = databaseName(url);
  await onServer(url, async (client) => {
    await client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await client.query(`CREATE DATABASE "${name}"`);
  });
}

export async function drop(url: string, guard: DatabaseGuard = assertDisposable): Promise<void> {
  guard(url);
  const name = databaseName(url);
  await onServer(url, (client) => client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`));
}

export async function withClient<T>(
  url: string,
  run: (client: pg.Client) => Promise<T>,
): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

/**
 * A Prisma config for a migrations folder that is not the repository's (a
 * test's fixture). Written under `node_modules/.cache`, where `prisma/config`
 * resolves and nothing is committed.
 */
function configFor(migrationsDir: string): string {
  // Absolute, and never empty: the config resolves a relative path from its
  // own directory, and Prisma deploys a folder it cannot find as "nothing to
  // apply", exit 0 (T73.7, found by a probe that passed a relative path).
  const folder = resolve(migrationsDir);
  if (
    !existsSync(folder) ||
    !readdirSync(folder, { withFileTypes: true }).some((entry) => entry.isDirectory())
  ) {
    throw new Error(`db-check: ${folder} holds no migration folder`);
  }
  const dir = join(REPO, "node_modules/.cache/db-check");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `prisma.config.${process.pid}.${Date.now()}.ts`);
  writeFileSync(
    path,
    [
      'import { defineConfig } from "prisma/config";',
      "export default defineConfig({",
      `  schema: ${JSON.stringify(join(REPO, "prisma/schema"))},`,
      `  migrations: { path: ${JSON.stringify(folder)} },`,
      "  datasource: { url: process.env.DATABASE_URL! },",
      "});",
      "",
    ].join("\n"),
  );
  return path;
}

export function prisma(args: string[], databaseUrl: string, migrationsDir?: string): string {
  const config = migrationsDir ? ["--config", configFor(migrationsDir)] : [];
  return execFileSync("npx", ["--no", "prisma", ...args, ...config], {
    cwd: REPO,
    encoding: "utf8",
    env: { ...process.env, DATABASE_URL: databaseUrl },
    stdio: ["ignore", "pipe", "pipe"],
  });
}

export interface DeployResult {
  ok: boolean;
  /** The migration that failed, read from `_prisma_migrations`, when one did. */
  failed?: string;
  output: string;
}

/** Invariant 1: `migrate deploy` from nothing. */
export async function deploy(
  url: string,
  migrationsDir?: string,
  guard: DatabaseGuard = assertDisposable,
): Promise<DeployResult> {
  guard(url);
  try {
    return { ok: true, output: prisma(["migrate", "deploy"], url, migrationsDir) };
  } catch (error) {
    const output = String((error as { stderr?: string }).stderr ?? error);
    const failed = await withClient(url, async (client) => {
      const rows = await client
        .query<{ name: string }>(
          "SELECT migration_name AS name FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL",
        )
        .catch(() => ({ rows: [] as { name: string }[] }));
      return rows.rows[0]?.name;
    });
    return { ok: false, failed, output };
  }
}

/**
 * Invariant 2: the SQL that would take the migrated database to the schema.
 * Empty when they agree.
 */
export function diffAgainstSchema(url: string, schemaDir = join(REPO, "prisma/schema")): string {
  assertDisposable(url);
  const script = prisma(
    ["migrate", "diff", "--from-config-datasource", "--to-schema", schemaDir, "--script"],
    url,
  );
  return script
    .split("\n")
    .filter((line) => line.trim() !== "" && line.trim() !== "-- This is an empty migration.")
    .join("\n");
}

export interface CatalogueKey {
  constraint: string;
  table: string;
  columns: string[];
  target: string;
  /** The referenced columns, in key order. */
  targetColumns: string[];
  /** `CASCADE`, `SET NULL`, `RESTRICT`, `NO ACTION` or `SET DEFAULT`. */
  onDelete: string;
}

/** Invariant 8's input: every foreign key in the migrated database. */
export async function foreignKeys(url: string): Promise<CatalogueKey[]> {
  return withClient(url, async (client) => {
    const { rows } = await client.query<CatalogueKey>(`
      SELECT con.conname AS "constraint", src.relname AS "table", dst.relname AS target,
             ARRAY(SELECT att.attname::text FROM unnest(con.conkey) WITH ORDINALITY AS k(num, pos)
                   JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = k.num
                   ORDER BY k.pos) AS columns,
             ARRAY(SELECT att.attname::text FROM unnest(con.confkey) WITH ORDINALITY AS k(num, pos)
                   JOIN pg_attribute att ON att.attrelid = con.confrelid AND att.attnum = k.num
                   ORDER BY k.pos) AS "targetColumns",
             CASE con.confdeltype WHEN 'a' THEN 'NO ACTION' WHEN 'r' THEN 'RESTRICT'
                  WHEN 'c' THEN 'CASCADE' WHEN 'n' THEN 'SET NULL' ELSE 'SET DEFAULT' END AS "onDelete"
        FROM pg_constraint con
        JOIN pg_class src ON src.oid = con.conrelid
        JOIN pg_class dst ON dst.oid = con.confrelid
       WHERE con.contype = 'f' AND src.relnamespace = 'public'::regnamespace
       ORDER BY src.relname, con.conname`);
    return rows;
  });
}
