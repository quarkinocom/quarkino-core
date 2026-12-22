import { Worker, type Job } from "bullmq";
import { createRedisConnection } from "../connection.js";
import { QueueName } from "../queue-names.js";
import { logger } from "../../logger.js";
import { STORAGE_DELETE_SOURCE_JOB } from "../queues.js";
import {
  runMigration,
  runSourceDeletion,
} from "../../../services/storage/storage-migration.service.js";

/**
 * Runs migrations between storage locations, and the removal of a migration's
 * source copies (#158 C). One job at a time: a migration copies every file of
 * the instance, and a second one beside it would compete for the same rows.
 */
export async function processStorageMigration(job: Job<{ migrationId: string }>): Promise<void> {
  if (job.name === STORAGE_DELETE_SOURCE_JOB) {
    await runSourceDeletion(job.data.migrationId);
    return;
  }
  await runMigration(job.data.migrationId);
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
  });
  return worker;
}
