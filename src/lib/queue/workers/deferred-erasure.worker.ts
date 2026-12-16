import { Worker, type Job } from "bullmq";
import { createRedisConnection } from "../connection.js";
import { QueueName } from "../queue-names.js";
import { logger } from "../../logger.js";
import { runDeferredErasureSweep } from "../../../services/privacy/deferred-erasure-sweep.service.js";

/**
 * The repeatable sweep of postponed erasures (B8): carries out the ones whose
 * retention has lapsed, deleting the fiscal document in full and closing the
 * request. The date on the request governs, never today's setting.
 *
 * `concurrency: 1`: this deletes documents, and two passes over the same
 * requests would only do the same work twice. Idempotent either way.
 */
export async function processDeferredErasure(_job: Job): Promise<void> {
  await runDeferredErasureSweep();
}

export function startDeferredErasureWorker(): Worker {
  const worker = new Worker(QueueName.DeferredErasure, processDeferredErasure, {
    connection: createRedisConnection(),
    concurrency: 1,
  });

  worker.on("failed", (job, err) => {
    logger.error(
      { jobId: job?.id, attemptsMade: job?.attemptsMade, error: err.message },
      "deferred-erasure job failed",
    );
  });

  return worker;
}
