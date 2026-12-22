import { Worker, type Job } from "bullmq";
import { createRedisConnection } from "../connection.js";
import { QueueName } from "../queue-names.js";
import { logger } from "../../logger.js";
import { sweepRetention } from "../../../services/retention/purge-sweep.js";

/**
 * The repeatable retention sweep (M20 T20.13, generalised by M37 T37.5b).
 *
 * It used to prune one table by name. It now runs every job the purge REGISTRY
 * declares, so adding a purge is a registry entry rather than a second worker —
 * and, more to the point, every purge that exists is somewhere a reviewer can
 * see all of them at once. Still idempotent, so overlapping runs are safe.
 */
export async function processSecurityRetention(_job: Job): Promise<void> {
  const results = await sweepRetention();
  if (!results) {
    // An operator's "purge now" is running; it takes what this sweep would.
    logger.info("retention sweep skipped: a purge is already running");
    return;
  }
  for (const result of results) {
    // Only when it did something. A sweep that deleted nothing is the normal
    // case and does not need a line every day.
    if (result.deleted > 0) {
      logger.info(
        { job: result.key, model: result.model, deleted: result.deleted, cutoff: result.cutoff },
        "retention sweep",
      );
    }
  }
}

export function startSecurityRetentionWorker(): Worker {
  const worker = new Worker(QueueName.SecurityRetention, processSecurityRetention, {
    connection: createRedisConnection(),
    concurrency: 1,
  });

  worker.on("failed", (job, err) => {
    logger.error(
      { jobId: job?.id, attemptsMade: job?.attemptsMade, error: err.message },
      "security-retention job failed",
    );
  });

  return worker;
}
