import { Worker, type Job } from "bullmq";
import { createRedisConnection } from "../connection.js";
import { QueueName } from "../queue-names.js";
import { logger } from "../../logger.js";
import { STORAGE_DELETE_SOURCE_JOB, STORAGE_RECONCILE_JOB } from "../queues.js";
import {
  abandonStorageJob,
  reconcileStorageWrites,
  runMigration,
  runSourceDeletion,
} from "../../../services/storage/storage-migration.service.js";

/**
 * Runs migrations between storage locations, and the removal of a migration's
 * source copies (#158 C). One job at a time: a migration copies every file of
 * the instance, and a second one beside it would compete for the same rows.
 */
export async function processStorageMigration(job: Job<{ migrationId: string }>): Promise<void> {
  // The write journal's reconciliation (#178) shares the queue: one job at a time.
  if (job.name === STORAGE_RECONCILE_JOB) {
    await reconcileStorageWrites();
    return;
  }
  if (job.name === STORAGE_DELETE_SOURCE_JOB) {
    await runSourceDeletion(job.data.migrationId);
    return;
  }
  await runMigration(job.data.migrationId);
}

/**
 * A failure BullMQ will not retry (the last attempt, or a job stalled past the
 * limit) ends the migration rather than leaving it in flight for ever.
 */
export async function onStorageMigrationJobFailed(
  job: Pick<Job<{ migrationId: string }>, "name" | "data" | "attemptsMade" | "opts"> | undefined,
  err: Error,
): Promise<void> {
  if (!job || job.name === STORAGE_RECONCILE_JOB) return;
  const final = job.attemptsMade >= (job.opts.attempts ?? 1) || /stalled/i.test(err.message);
  if (!final) return;
  await abandonStorageJob(job.name, job.data.migrationId, err.message);
}

export function startStorageMigrationWorker(): Worker {
  const worker = new Worker(QueueName.StorageMigration, processStorageMigration, {
    connection: createRedisConnection(),
    concurrency: 1,
    // A pass over a large library holds the job for a long time; the lock is renewed meanwhile.
    lockDuration: 120_000,
  });
  worker.on("failed", (job, err) => {
    logger.error(
      { jobId: job?.id, attemptsMade: job?.attemptsMade, error: err.message },
      "storage-migration job failed",
    );
    onStorageMigrationJobFailed(job, err).catch((cause: unknown) => {
      logger.error(
        { jobId: job?.id, err: cause },
        "storage-migration: could not end the migration",
      );
    });
  });
  return worker;
}
