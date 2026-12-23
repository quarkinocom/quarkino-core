import { Worker, type Job } from "bullmq";
import { createRedisConnection } from "../connection.js";
import { QueueName } from "../queue-names.js";
import { logger } from "../../logger.js";
import { runUploadGrantSweep } from "../../../services/media/upload-grant-sweep.service.js";
import { runOrphanPurge } from "../../../services/media/orphan-purge.service.js";
import { ORPHAN_PURGE_JOB } from "../queues.js";

/**
 * The repeatable abandoned-upload sweep (M60 T60.5, #204): removes the objects
 * of grants that expired without ever being confirmed.
 *
 * `concurrency: 1`, and here that is a correctness setting rather than a
 * politeness one — this is the only job in the system that deletes objects, and
 * two passes over one corpus would have each seeing grants the other is in the
 * middle of. The sweep is idempotent, so overlapping runs would not corrupt
 * anything; they would simply do the same work twice and log it twice.
 */
export async function processUploadGrantSweep(job: Job): Promise<void> {
  // The opt-in orphan purge (#158 G) shares the queue: both delete objects.
  if (job.name === ORPHAN_PURGE_JOB) {
    await runOrphanPurge();
    return;
  }
  await runUploadGrantSweep();
}

export function startUploadGrantSweepWorker(): Worker {
  const worker = new Worker(QueueName.UploadGrantSweep, processUploadGrantSweep, {
    connection: createRedisConnection(),
    concurrency: 1,
  });

  worker.on("failed", (job, err) => {
    logger.error(
      { jobId: job?.id, attemptsMade: job?.attemptsMade, error: err.message },
      "upload-grant-sweep job failed",
    );
  });

  return worker;
}
