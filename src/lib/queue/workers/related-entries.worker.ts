import { Worker, type Job } from "bullmq";
import { createRedisConnection } from "../connection.js";
import { QueueName } from "../queue-names.js";
import { logger } from "../../logger.js";
import { recomputeRelatedEntries } from "../../../services/content/related-entries.service.js";

/**
 * The recurring related-content recomputation (M66 T66.3, #430).
 *
 * `concurrency: 1`, and here it is correctness rather than politeness: the run
 * replaces the whole table inside one transaction, and two of them would each
 * be deleting what the other had just written.
 *
 * A failure is logged and the job ends. The previous results stay in place —
 * that is AC 9, and it lives in the service's transaction rather than here:
 * a worker cannot un-empty a table its own service emptied.
 */
export async function processRelatedEntries(_job: Job): Promise<void> {
  await recomputeRelatedEntries();
}

export function startRelatedEntriesWorker(): Worker {
  const worker = new Worker(QueueName.RelatedEntries, processRelatedEntries, {
    connection: createRedisConnection(),
    concurrency: 1,
  });

  worker.on("failed", (job, err) => {
    logger.error(
      { jobId: job?.id, attemptsMade: job?.attemptsMade, error: err.message },
      "related-entries job failed",
    );
  });

  return worker;
}
