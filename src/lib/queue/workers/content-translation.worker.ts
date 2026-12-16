import { Worker, type Job } from "bullmq";
import { createRedisConnection } from "../connection.js";
import { QueueName } from "../queue-names.js";
import { logger } from "../../logger.js";
import { runTranslationJob } from "../../../services/content/translate-job.service.js";

export interface TranslationJobData {
  jobId: string;
}

/**
 * Runs one translation job (M45 T45.2c).
 *
 * The retry policy lives INSIDE the service rather than here, and deliberately:
 * BullMQ's retry would re-run the whole job, calling the provider again for
 * every locale including the ones that already succeeded — which is a bill for
 * work already done. The service retries the transient failures per batch and
 * records a terminal one, so a job runs once.
 *
 * Exported for direct unit testing (a Job-shaped object is enough).
 */
export async function processContentTranslation(job: Job<TranslationJobData>): Promise<void> {
  const outcome = await runTranslationJob(job.data.jobId);
  logger.info(
    { jobId: job.data.jobId, status: outcome.status, written: outcome.written },
    "translation job finished",
  );
}

export function startContentTranslationWorker(): Worker {
  const worker = new Worker(QueueName.ContentTranslation, processContentTranslation, {
    connection: createRedisConnection(),
    // Two at a time. A translation job is almost entirely waiting on a vendor,
    // so a higher number buys latency — but every concurrent job is spend, and
    // with no ceiling in the design (D45.4) the concurrency IS one of the
    // things bounding how fast a mistake can become expensive.
    concurrency: 2,
  });

  worker.on("failed", (job, err) => {
    logger.error({ jobId: job?.data?.jobId, err }, "translation job failed");
  });

  return worker;
}
