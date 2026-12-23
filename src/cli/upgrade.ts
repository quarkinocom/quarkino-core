import pg from "pg";
import type { PrismaClient } from "../generated/prisma/client.js";
import { InstallFailedError, upgradeInstance, type UpgradeReport } from "../data/install.js";
import {
  completeUpgrade,
  failUpgrade,
  hasUpgradeHistory,
  installedVersion,
  interruptDeadRuns,
  recordNotification,
  startUpgrade,
  type UpgradeRow,
} from "../data/upgrade-history.js";
import {
  declaredSchedulers,
  removeUndeclaredSchedulers,
  type RemovedScheduler,
} from "../data/installed-schedulers.js";
import { schemaState } from "../data/schema-state.js";
import { LOCALES_DIR_VARIABLE } from "../i18n/locales-directory.js";
import { runInComposition } from "../modules/composed.js";
import { composeSelection } from "../modules/locales-unit.js";
import {
  MODULES_VARIABLE,
  moduleSelectionFor,
  resolveModuleSelection,
} from "../modules/selection.js";
import { notifyNow, type DeliveryOutcome } from "../services/notifications/deliver-now.js";
import { buildVersion } from "../version.js";
import { parse, UPGRADE_USAGE, UsageError, type Command, type CommandContext } from "./command.js";
import { describeSync } from "./describe.js";
import { appliedIn, applyMigrations, MigrationFailedError } from "./migrate.js";
import { preflight } from "./preflight/command.js";
import { EXIT } from "./reporter.js";
import { queueDivisionPackUpdates } from "../services/geo/packs/division-pack.service.js";

/**
 * `quarkino upgrade [--backup-file <path>] [--backup-confirmed]` (M74 T74.8):
 * one run at a time, recorded, and reported to ops however it ends.
 *
 * 1. The upgrade lock, on a connection of its own: a second run exits 1
 *    having written nothing. The lock dies with its connection, so a run
 *    killed outright frees it.
 * 2. Preflight (T74.7): a refusal exits 2, having written nothing.
 * 3. A run left `RUNNING` by one that died is `INTERRUPTED`; this run's row
 *    is written `RUNNING`. On a database from before the history, once the
 *    migrations have made the table.
 * 4. `migrate deploy`. A failed migration ends the run there: the sync does
 *    not run on a schema that is not this build's.
 * 5. `upgradeInstance`: adoption if owed, the reference data, the secrets.
 *    Then the job schedulers the worker recorded that this build no longer
 *    declares are removed (#1283); a failure there is a warning.
 * 6. The row, completed or failed, and ops told through `notifyNow`, which
 *    does not wait for a worker: `notification: delivered|queued|skipped|failed`.
 *
 * A run with nothing to upgrade, the installed version already this build's
 * and no migration pending or failed, is a restart: the compose bundle runs
 * `upgrade` on every `docker compose up` (T74.9). It still syncs, since a
 * module or a locale may have been switched on, and it records no run and
 * tells nobody. It fails like any other run, and a failure is recorded.
 */

/**
 * The upgrade lock's key. Not Prisma Migrate's, `72707369`, which `migrate
 * deploy` takes inside this run, nor any key the application takes.
 */
export const UPGRADE_LOCK_KEY = 4_400_874;

export interface UpgradeLock {
  release(): Promise<void>;
}

/** The lock, or `held` when another run has it. Throws when the database does not answer. */
export async function takeUpgradeLock(url: string): Promise<UpgradeLock | "held"> {
  const client = new pg.Client({
    connectionString: url,
    connectionTimeoutMillis: 5_000,
    application_name: "quarkino upgrade",
  });
  client.on("error", () => {});
  await client.connect();
  const { rows } = await client.query<{ held: boolean }>(
    "SELECT pg_try_advisory_lock($1) AS held",
    [UPGRADE_LOCK_KEY],
  );
  if (!rows[0]?.held) {
    await client.end().catch(() => {});
    return "held";
  }
  return {
    async release() {
      await client.query("SELECT pg_advisory_unlock($1)", [UPGRADE_LOCK_KEY]).catch(() => {});
      await client.end().catch(() => {});
    },
  };
}

/** The migration left failed, and the database's own words for why: one line, bounded. */
async function failedMigration(
  client: PrismaClient,
): Promise<{ name: string | null; error: string | null }> {
  const [row] = await client.$queryRaw<{ name: string; logs: string | null }[]>`
    SELECT migration_name AS name, logs FROM _prisma_migrations
     WHERE finished_at IS NULL AND rolled_back_at IS NULL
     ORDER BY started_at DESC LIMIT 1`.catch(() => []);
  const error = row?.logs ? (/^ERROR: (.+)$/m.exec(row.logs)?.[1] ?? null) : null;
  return { name: row?.name ?? null, error };
}

/** What a failure said, as one line a person can act on, and no longer than a line. */
function oneLine(text: string, databaseUrl: string | undefined): string {
  let line =
    text
      .split("\n")
      .find((part) => part.trim() !== "")
      ?.trim() ?? text;
  try {
    const secret = databaseUrl ? decodeURIComponent(new URL(databaseUrl).password) : "";
    if (secret) line = line.split(secret).join("***");
  } catch {
    // A URL that does not parse holds nothing to take out.
  }
  return line.length > 300 ? `${line.slice(0, 297)}...` : line;
}

const OUTCOMES = [
  "created",
  "converged",
  "defaultUpdated",
  "customised",
  "deletedByOperator",
  "unchanged",
] as const;

function syncCounts(report: UpgradeReport["sync"]): Record<string, number> {
  return Object.fromEntries(
    OUTCOMES.map((outcome) => [
      outcome,
      report.definitions.reduce((sum, definition) => sum + definition[outcome].length, 0),
    ]),
  );
}

const seconds = (since: Date) => `${((Date.now() - since.getTime()) / 1000).toFixed(1)} s`;

export const upgradeCommand: Command = async (args, context) => {
  const { values, positionals } = parse(args, {
    "backup-file": { type: "string" },
    "backup-confirmed": { type: "boolean", default: false },
  });
  if (positionals.length > 0) throw new UsageError(`usage: quarkino ${UPGRADE_USAGE}`);
  const { reporter, env } = context;

  // 1. The lock. A database that does not answer is preflight's to name.
  let lock: UpgradeLock | "held" | null = null;
  if (env.DATABASE_URL) {
    try {
      lock = await takeUpgradeLock(env.DATABASE_URL);
    } catch {
      lock = null;
    }
  }
  if (lock === "held") {
    reporter.error("✖ Another upgrade is running. This one did nothing.");
    return { exitCode: EXIT.failed, result: { running: true } };
  }
  try {
    // 2. Preflight.
    if (context.preflight !== false) {
      const report = await preflight("upgrade", context, {
        backupConfirmed: values["backup-confirmed"],
        ...(values["backup-file"] !== undefined ? { backupFile: values["backup-file"] } : {}),
      });
      if (!report.ok) return { exitCode: EXIT.refused, result: { preflight: report } };
    }
    if (!lock) {
      reporter.error("✖ The upgrade lock could not be taken: the database did not answer.");
      return { exitCode: EXIT.failed };
    }
    return await upgrade(context);
  } finally {
    if (lock) await lock.release();
  }
};

async function upgrade(context: CommandContext) {
  const { reporter, env } = context;
  // What this instance runs, composed before anything is changed: it reads no
  // database, a module list that names nothing real is refused before a
  // migration runs, and ops' notice below, sent on success or failure, reads
  // the events this composition sends (M76 D76.4).
  const selection =
    context.modules !== undefined
      ? moduleSelectionFor(context.modules)
      : resolveModuleSelection(env[MODULES_VARIABLE]);
  const composition = composeSelection(selection, env[LOCALES_DIR_VARIABLE] || undefined);
  const client = await context.client();
  const target = buildVersion(env);
  const from = await installedVersion(client);
  const startedAt = new Date();
  const fromText = from ?? "(none recorded)";
  const state = await schemaState(client, context.migrations);
  const unchanged = from === target && state.pending.length === 0 && state.failed.length === 0;
  reporter.say(
    unchanged
      ? `Already at ${target}, with no migration pending.`
      : `Upgrading from ${fromText} to ${target}.`,
  );

  // 3. The record, where the table is. A run a dead one left RUNNING is
  // marked first, whether or not this one is recorded.
  let row: UpgradeRow | null = null;
  let swept = false;
  const record = async (write: boolean) => {
    if (row || !(await hasUpgradeHistory(client))) return;
    if (!swept) {
      swept = true;
      const interrupted = await interruptDeadRuns(client);
      if (interrupted > 0) {
        reporter.warn(
          `⚠ ${interrupted} earlier run${interrupted === 1 ? "" : "s"} died running: now interrupted.`,
        );
      }
    }
    if (write)
      row = await startUpgrade(client, { fromVersion: from, toVersion: target, startedAt });
  };
  await record(!unchanged);

  const failed = async (
    phase: string,
    migration: string | null,
    error: string,
    applied: string[],
  ) => {
    await record(true);
    const current = row;
    if (current) {
      await failUpgrade(client, current.id, {
        phase,
        migration,
        error,
        migrationsApplied: applied,
      });
    }
    const notification = await tellOps(
      "system.upgrade_failed",
      {
        fromVersion: fromText,
        toVersion: target,
        phase,
        migration: migration ?? "none",
        error,
        at: new Date().toISOString(),
      },
      current,
    );
    reporter.error(`✖ ${phase}${migration ? ` (${migration})` : ""}: ${error}`);
    reporter.warn(
      phase === "migrate"
        ? "The migrations before it are applied, and the reference data was not synced. Fix the cause, then run `quarkino upgrade` again, or restore the backup taken before it."
        : "The migrations are applied. Fix the cause and run `quarkino upgrade` again.",
    );
    reporter.say(`notification: ${notification}`);
    return {
      exitCode: EXIT.failed,
      result: {
        from,
        to: target,
        status: "failed",
        phase,
        migration,
        error,
        migrationsApplied: applied,
        notification,
      },
    };
  };

  // 4. The migrations.
  let applied: string[] = [];
  if (context.migrate && !unchanged) {
    try {
      applied = appliedIn(applyMigrations(env, context.migrations));
      reporter.say(
        applied.length === 0
          ? "✓ Migrations: nothing pending."
          : `✓ Migrations: applied ${applied.join(", ")}.`,
      );
    } catch (error) {
      if (!(error instanceof MigrationFailedError)) throw error;
      const stopped = await failedMigration(client);
      const lines = error.output.split("\n");
      const before = appliedIn(lines).filter((name) => name !== stopped.name);
      return failed(
        "migrate",
        stopped.name,
        oneLine(stopped.error ?? error.output, env.DATABASE_URL),
        before,
      );
    }
  }
  await record(!unchanged);

  // 5. Adoption, the reference data, the secrets.
  let upgraded: UpgradeReport;
  try {
    upgraded = await runInComposition(composition, () =>
      upgradeInstance(client, {
        version: target,
        modules: selection,
        ...(context.migrations ? { migrations: context.migrations } : {}),
      }),
    );
  } catch (error) {
    if (!(error instanceof InstallFailedError)) throw error;
    return failed(error.phase, null, oneLine(error.reason, env.DATABASE_URL), applied);
  }
  if (upgraded.adopted) {
    const { siteName, defaultLocale, baseCurrency } = upgraded.adopted.context;
    reporter.say(
      `✓ Adopted an instance installed before bootstrap was recorded: "${siteName}", ${defaultLocale}, ${baseCurrency}.`,
    );
  }
  for (const line of describeSync(upgraded.sync)) reporter.say(line);
  for (const key of upgraded.secretsGenerated) reporter.say(`✓ generated the instance's ${key}`);
  if (upgraded.secretHistoryScrubbed > 0) {
    reporter.say(
      `✓ removed ${upgraded.secretHistoryScrubbed} recorded secret value(s) from the change history`,
    );
  }

  const stamped = Object.values(upgraded.storage.stamped).reduce((sum, n) => sum + n, 0);
  if (stamped > 0) {
    reporter.say(
      `✓ recorded location "${upgraded.storage.location}" on ${stamped} stored object(s) written before locations were kept`,
    );
  }

  // The job schedulers this build no longer declares (#1283). A failure here
  // does not fail the upgrade: its work is done, and the worker removes the
  // same schedulers when it starts.
  let schedulersRemoved: RemovedScheduler[] = [];
  try {
    schedulersRemoved = await removeUndeclaredSchedulers(
      client,
      declaredSchedulers(selection.units),
    );
    for (const entry of schedulersRemoved) {
      reporter.say(
        `✓ removed the job scheduler ${entry.queue}/${entry.key}, which ${entry.module} declared and this build does not` +
          (entry.wasScheduled ? "" : " (Redis no longer had it)"),
      );
    }
  } catch (error) {
    reporter.warn(
      `⚠ The job schedulers no module declares were not removed: ${oneLine(
        error instanceof Error ? error.message : String(error),
        env.DATABASE_URL,
      )}. The worker removes them when it starts.`,
    );
  }
  const removedSchedulers = schedulersRemoved.map(({ queue, key, module }) => ({
    queue,
    key,
    module,
  }));

  // The division packs this instance installed, at another version than the
  // image carries: each is queued for an update, which the worker applies. The
  // upgrade never holds a pack's places itself, and a pack nobody installed is
  // never touched. A failure does not fail the upgrade: the operator can update
  // the pack from the panel.
  let divisionPacksQueued: string[] = [];
  try {
    divisionPacksQueued = await queueDivisionPackUpdates();
    for (const key of divisionPacksQueued) {
      reporter.say(`✓ queued the division pack ${key} for an update to this image's version`);
    }
  } catch (error) {
    reporter.warn(
      `⚠ The installed division packs were not queued for an update: ${oneLine(
        error instanceof Error ? error.message : String(error),
        env.DATABASE_URL,
      )}. Update them from the panel.`,
    );
  }

  // 6. The record, and ops.
  const sync = syncCounts(upgraded.sync);
  if (unchanged) {
    reporter.say("✓ Nothing to upgrade: no run recorded, and no notice sent.");
    return {
      exitCode: EXIT.ok,
      result: {
        from,
        to: target,
        status: "current",
        migrationsApplied: applied,
        sync,
        secretsGenerated: upgraded.secretsGenerated,
        schedulersRemoved: removedSchedulers,
        divisionPacksQueued,
      },
    };
  }
  const current = row as UpgradeRow | null;
  if (current) await completeUpgrade(client, current.id, { migrationsApplied: applied, sync });
  const duration = seconds(startedAt);
  const notification = await tellOps(
    "system.upgrade_completed",
    {
      fromVersion: fromText,
      toVersion: target,
      duration,
      migrations: String(applied.length),
      at: new Date().toISOString(),
    },
    current,
  );
  reporter.say(`✓ Upgraded from ${fromText} to ${target} in ${duration}.`);
  reporter.say(`notification: ${notification}`);
  return {
    exitCode: EXIT.ok,
    result: {
      from,
      to: target,
      status: "completed",
      migrationsApplied: applied,
      sync,
      secretsGenerated: upgraded.secretsGenerated,
      schedulersRemoved: removedSchedulers,
      divisionPacksQueued,
      notification,
    },
  };

  /** Ops told, and the row says how. */
  async function tellOps(
    eventKey: string,
    variables: Record<string, string>,
    upgradeRow: UpgradeRow | null,
  ): Promise<DeliveryOutcome> {
    const outcome = await runInComposition(composition, () =>
      notifyNow(eventKey, variables, {
        type: "instance_upgrade",
        id: upgradeRow?.id ?? `${startedAt.getTime()}`,
      }),
    );
    if (upgradeRow) await recordNotification(client, upgradeRow.id, outcome);
    return outcome;
  }
}
