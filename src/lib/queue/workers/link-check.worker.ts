import { Worker, type Job } from "bullmq";
import { createRedisConnection } from "../connection.js";
import { QueueName } from "../queue-names.js";
import { logger } from "../../logger.js";
import { checkOneRun, sweepStaleLinkChecks } from "../../../services/seo/link-check.service.js";

/**
 * The operator-triggered outbound link check (M65 T65.5, #503).
 *
 * `concurrency: 1`, and here it is a **politeness** setting as much as a
 * correctness one. This is the only job in the system that connects to
 * addresses somebody outside chose, and the sequential fixed delay the service
 * applies within a run stops meaning anything if two runs execute at once —
 * a domain cited by two operators would see both streams and count them
 * together.
 */
export async function processLinkCheck(job: Job<{ runId: string }>): Promise<void> {
  await sweepStaleLinkChecks();
  await checkOneRun(job.data.runId);
}

export function startLinkCheckWorker(): Worker {
  const worker = new Worker(QueueName.LinkCheck, processLinkCheck, {
    connection: createRedisConnection(),
    concurrency: 1,
  });

  worker.on("failed", (job, err) => {
    logger.error(
      { jobId: job?.id, runId: job?.data?.runId, error: err.message },
      "link-check job failed",
    );
  });

  return worker;
}
