import { execSync } from "node:child_process";
import { join } from "node:path";
import { Client } from "pg";
import {
  ROOT_ORGANIZATION_ID,
  ROOT_ORGANIZATION_KEY,
} from "../../src/services/organization/constants.js";
import { truncateAttributionLog } from "./attribution.js";
import {
  appliedMigrations,
  assertRebuildable,
  folderMigrations,
  historyMismatch,
  type RebuildGuard,
} from "./migration-history.js";
import {
  assertSafeDatabaseName,
  databaseNameFor,
  isSharded,
  templateDatabaseName,
  workerSlots,
} from "./workers.js";

/**
 * Vitest global setup — runs ONCE before the whole suite, in the main
 * process, so individual test files can assume a real, migrated database.
 *
 * Two topologies, one code path (M30 T30.1):
 *
 *   TEST_WORKERS=1  → the historical behaviour: create `<base>` if missing and
 *                     `prisma migrate deploy` it. Files run in sequence against
 *                     that one database.
 *   TEST_WORKERS=N  → migrate a **template** database once, then clone it into
 *                     `<base>_w1..<base>_wN` with `CREATE DATABASE … TEMPLATE`.
 *                     Cloning is a file copy, so provisioning N workers costs
 *                     one migration run plus N cheap copies — not N migrations.
 *
 * The per-worker databases are dropped and re-cloned on every run rather than
 * reused, so a schema change can never leave a worker on a stale copy.
 *
 * The database it migrates is rebuilt when its history is no longer a prefix
 * of the folder (M73 T73.6): after a squash, or a migration edited after it was
 * applied. `migrate deploy` can do neither, so no one hand-drops a test
 * database after a squash. Only the harness's own databases are ever dropped
 * (`migration-history.ts`).
 */

const MIGRATIONS = join(import.meta.dirname, "../../prisma/migrations");

/** `prisma migrate deploy` — apply pending migrations, never prompt, never reset. */
function deployMigrations(databaseUrl: string): void {
  execSync("npx --no prisma migrate deploy", {
    stdio: "inherit",
    env: { ...process.env, DATABASE_URL: databaseUrl },
  });
}

/** A client on the maintenance database — you can't CREATE/DROP the database you're connected to. */
async function connectToMaintenanceDb(databaseUrl: string): Promise<Client> {
  const adminUrl = new URL(databaseUrl);
  adminUrl.pathname = "/postgres";
  const admin = new Client({ connectionString: adminUrl.toString() });
  await admin.connect();
  return admin;
}

async function databaseExists(admin: Client, name: string): Promise<boolean> {
  const { rowCount } = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [name]);
  return rowCount !== 0;
}

async function createDatabase(admin: Client, name: string, template?: string): Promise<void> {
  assertSafeDatabaseName(name);
  const from = template ? ` TEMPLATE "${assertSafeDatabaseName(template)}"` : "";
  await admin.query(`CREATE DATABASE "${name}"${from}`);
}

/**
 * `WITH (FORCE)` terminates any connection still holding the database — a
 * crashed previous run would otherwise leave a session behind and block both
 * the drop and, for the template, the clone.
 */
async function dropDatabase(admin: Client, name: string): Promise<void> {
  await admin.query(`DROP DATABASE IF EXISTS "${assertSafeDatabaseName(name)}" WITH (FORCE)`);
}

/**
 * 🔴 The root organisation, in the database every file starts on.
 *
 * It is an invariant every code path relies on (a `users` trigger enrols each
 * new account in it), and until the M73 squash a migration inserted it, so a
 * migrated database had it. The baseline carries no rows: an instance gets it
 * from `bootstrap`, and a test file from `resetDatabase`. A file that never
 * resets (`system-info`, `system-extension-points`) then had it only when
 * another file had run before it on the same worker, and failed on a foreign
 * key when it ran first. Written here, once, on the database the workers are
 * cloned from, it is there whichever file a worker opens with.
 *
 * A fixture history with no such table (`test-database-rebuild.test.ts`) is
 * left as it is.
 */
async function seedInvariants(databaseUrl: string): Promise<void> {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const { rows } = await client.query<{ present: boolean }>(
      "SELECT to_regclass('public.organizations') IS NOT NULL AND " +
        "to_regclass('public.organization_key_claims') IS NOT NULL AS present",
    );
    if (!rows[0]?.present) return;
    await client.query(
      `INSERT INTO "organizations" ("id", "key", "name", "is_root", "updated_at")
       VALUES ($1, $2, 'Root', true, CURRENT_TIMESTAMP) ON CONFLICT DO NOTHING`,
      [ROOT_ORGANIZATION_ID, ROOT_ORGANIZATION_KEY],
    );
    await client.query(
      `INSERT INTO "organization_key_claims" ("key", "organization_id")
       VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [ROOT_ORGANIZATION_KEY, ROOT_ORGANIZATION_ID],
    );
  } finally {
    await client.end();
  }
}

function urlForDatabase(baseUrl: string, name: string): string {
  const url = new URL(baseUrl);
  url.pathname = `/${name}`;
  return url.toString();
}

export default async function setup(): Promise<void> {
  // 🔴 Truncate the attribution log first (#761).
  //
  // It is append-only by design, and `global-setup` is the only place that runs
  // exactly once per run — so this is the only place that can tell one run's
  // lines from the last one's. Without it the report mixes runs: the first real
  // use of the tool counted 884 files for an 875-file run, because the earlier
  // probing runs were still in the file.
  //
  // The miscount is the visible half. The dangerous half is that a run killed
  // mid-file leaves a start with no end, which the analyser deliberately treats
  // as still open — so a stale window from a previous run would overlap the next
  // run's and be reported as a collision that never happened. A tool that cries
  // collision on a healthy run is one nobody reads by the third time.
  truncateAttributionLog();

  await provisionTestDatabases({
    url:
      process.env.TEST_DATABASE_URL ??
      "postgresql://postgres:postgres@localhost:5435/quarkino_core_test",
    slots: isSharded() ? workerSlots() : [],
  });
}

export interface ProvisionOptions {
  /** `TEST_DATABASE_URL`: the database itself unsharded, the name the template and clones derive from sharded. */
  url: string;
  /** The worker slots cloned from the template. None runs unsharded, on the base database. */
  slots: readonly number[];
  /** The folder the history is compared with, and `migrate` deploys. */
  migrations?: string;
  migrate?: (databaseUrl: string) => void;
  /** Refuses a name the harness may not drop. The allowlist unless a test hands one in. */
  canDrop?: RebuildGuard;
  log?: (line: string) => void;
}

export interface ProvisionResult {
  /** The database migrated: the base unsharded, `<base>_tpl` sharded. */
  migrated: string;
  /** Why it was rebuilt first, or null when its history was a prefix of the folder. */
  rebuilt: string | null;
}

export async function provisionTestDatabases(options: ProvisionOptions): Promise<ProvisionResult> {
  const {
    url,
    slots,
    migrations = MIGRATIONS,
    migrate = deployMigrations,
    canDrop = assertRebuildable,
    log = (line) => console.log(line),
  } = options;
  const baseName = assertSafeDatabaseName(new URL(url).pathname.slice(1));
  // Unsharded, the base database is migrated and the files run on it. Sharded,
  // one migration run on the template every worker is cloned from.
  const target = slots.length === 0 ? baseName : templateDatabaseName(baseName);
  const targetUrl = urlForDatabase(url, target);
  // The maintenance session stays open throughout: it is connected to
  // `postgres`, not to the template, so it blocks neither the migration nor
  // the clones.
  const admin = await connectToMaintenanceDb(url);

  try {
    let rebuilt: string | null = null;
    if (!(await databaseExists(admin, target))) {
      await createDatabase(admin, target);
    } else {
      rebuilt = historyMismatch(await appliedMigrations(targetUrl), folderMigrations(migrations));
      if (rebuilt !== null) {
        canDrop(target);
        log(
          `test database "${target}": its migration history is not a prefix of the folder ` +
            `(${rebuilt}), so it is rebuilt from the migrations`,
        );
        await dropDatabase(admin, target);
        await createDatabase(admin, target);
      }
    }
    migrate(targetUrl);
    await seedInvariants(targetUrl);

    for (const slot of slots) {
      const name = databaseNameFor(baseName, slot);
      canDrop(name);
      await dropDatabase(admin, name);
      await createDatabase(admin, name, target);
    }
    return { migrated: target, rebuilt };
  } finally {
    await admin.end();
  }
}
