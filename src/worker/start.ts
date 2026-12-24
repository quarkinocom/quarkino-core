import type { Worker } from "bullmq";
import { prisma } from "../database/prisma.js";
import {
  declaredSchedulers,
  recordInstalledSchedulers,
  removeUndeclaredSchedulers,
} from "../data/installed-schedulers.js";
import { checkSchemaAtBoot } from "../data/schema-state.js";
import { logger as defaultLogger } from "../lib/logger.js";
import { unscheduleJob } from "../lib/queue/queues.js";
import { installScheduleFeatures } from "../services/features/scheduled-runs.js";
import { installJobHandlers } from "../lib/queue/job-handlers.js";
import { startStorageRuntime } from "../services/storage/storage-runtime.service.js";
import { startMessageOverrides } from "../services/i18n/message-override-runtime.js";
import { installProcessComposition } from "../modules/composed.js";
import { composeSelection } from "../modules/locales-unit.js";
import { warnDeprecatedUses } from "../modules/extension-points.js";
import { LOCALES_DIR_VARIABLE } from "../i18n/locales-directory.js";
import {
  logModuleSelection,
  resolveModuleSelection,
  selectModules,
  type ModuleChoice,
  type ModuleSelection,
} from "../modules/selection.js";

/**
 * The worker process's composition (M70 T70.5): the same selection the API
 * makes, applied to queues. The kernel's workers and schedules, then each
 * enabled module's, and nothing of a module that is off.
 *
 * "Nothing" includes Redis. A BullMQ job scheduler is state in Redis, not in
 * this process: one installed while commerce was enabled keeps enqueuing
 * reservation sweeps after the operator turned commerce off, onto a queue no
 * worker consumes any more, until something removes it. So on every start the
 * schedulers of every disabled module are removed, by the key and queue their
 * manifest declares, and a re-enabled module's are installed again by the same
 * idempotent upsert as always. What it installs is recorded, so the schedulers
 * of a module the build no longer has are removed too (#1283,
 * `src/data/installed-schedulers.ts`).
 */

export interface StartWorkerOptions {
  /** As `buildApp`'s: absent means whatever `QUARKINO_MODULES` says. */
  modules?: ModuleChoice;
  /** Where the boot line goes. The process logger unless a test hands one in. */
  log?: {
    info(object: object, message: string): void;
    /** Rollback mode is said here (M74 T74.8); the process logger when absent. */
    warn?(object: object, message: string): void;
  };
  /**
   * Run each enabled module's `verify` before any job starts (M72 T72.3). On
   * unless a caller turns it off: the worker's entry is the only other caller.
   */
  verifyStoredData?: boolean;
  /** As `buildApp`'s: absent means whatever `QUARKINO_LOCALES_DIR` says. */
  localesDir?: string;
  /**
   * Refuse a database behind this build before anything reads it, and run on
   * one ahead of it in rollback mode (M74 T74.8). On unless a caller turns it
   * off, as `verifyStoredData` is.
   */
  checkSchema?: boolean;
  /** Where this build's migrations are, for `checkSchema`. Default: `prisma/migrations`. */
  migrations?: string;
}

export interface WorkerHandle {
  readonly selection: ModuleSelection;
  /** Every worker this process started, and only those. */
  readonly workers: readonly Worker[];
  /** Close every started worker, letting in-flight jobs finish. */
  close(): Promise<void>;
}

export async function startWorker(options: StartWorkerOptions = {}): Promise<WorkerHandle> {
  const log = options.log ?? defaultLogger;
  const selection =
    options.modules === undefined
      ? resolveModuleSelection(process.env.QUARKINO_MODULES)
      : selectModules(options.modules);
  logModuleSelection(log, selection);
  if (options.checkSchema !== false) {
    const warn = options.log?.warn?.bind(options.log) ?? defaultLogger.warn.bind(defaultLogger);
    await checkSchemaAtBoot(prisma, { warn }, options.migrations);
  }
  // Which of its schedules stop while a feature is off (M72 T72.9).
  installScheduleFeatures(selection.units);
  // Each enabled unit's handlers for its jobs on another unit's queue, and the
  // names a disabled one declares, so its stale job is known (M76 T76.2).
  installJobHandlers(selection.units, selection.disabled);
  // Every registry a job reads (M72 T72.1), composed once here, and with them
  // which features exist outside any request (T70.6, M76 D76.4). The
  // operator's languages too: a job renders a notification in one (T72.6).
  const composition = composeSelection(
    selection,
    options.localesDir ?? process.env[LOCALES_DIR_VARIABLE],
  );
  installProcessComposition(composition);
  // A deprecated extension point still in use, said once per boot (M76 T76.7).
  const warn = options.log?.warn?.bind(options.log) ?? defaultLogger.warn.bind(defaultLogger);
  warnDeprecatedUses(composition, selection.units, (message) => warn({}, message));
  // What each enabled module needs to hold before a job runs (M72 T72.3): a
  // refusal stops the worker here, before it starts anything.
  if (options.verifyStoredData !== false) {
    for (const unit of selection.units) await unit.lifecycle?.verify?.(composition);
  }

  // Stop the switched-off modules producing work BEFORE anything starts, so a
  // failure to reach Redis refuses the boot instead of leaving a half-applied
  // selection behind.
  for (const module of selection.disabled) {
    for (const schedule of module.schedules) await unscheduleJob(schedule.queue, schedule.key);
  }
  // ...and what an earlier build installed that no enabled module declares
  // any more: a module gone from the build, a renamed key (#1283). By the
  // record of what was installed, so a runtime schedule is never touched.
  const declared = declaredSchedulers(selection.units);
  const removed = await removeUndeclaredSchedulers(prisma, declared);
  if (removed.length > 0) {
    log.info(
      { removed: removed.map((entry) => `${entry.queue}/${entry.key} (${entry.module})`) },
      "job schedulers no enabled module declares, removed",
    );
  }

  // Where new objects go, as stored, before any job writes one (#158).
  const stopStorageRuntime = await startStorageRuntime({ warn });
  // The operator's message overrides, before any job renders one (D-012 E).
  const stopMessageOverrides = await startMessageOverrides({ warn });

  const workers = selection.units.flatMap((unit) => unit.workers.map((entry) => entry.start()));
  for (const unit of selection.units) {
    for (const schedule of unit.schedules) await schedule.install();
  }
  await recordInstalledSchedulers(prisma, declared);
  log.info({ queues: workers.map((worker) => worker.name) }, "queue workers started");

  return Object.freeze({
    selection,
    workers: Object.freeze(workers),
    async close() {
      stopStorageRuntime();
      stopMessageOverrides();
      await Promise.all(workers.map((worker) => worker.close()));
    },
  });
}
