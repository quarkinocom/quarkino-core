import { Worker, type Job } from "bullmq";
import { createRedisConnection } from "../connection.js";
import { QueueName } from "../queue-names.js";
import { logger } from "../../logger.js";
import {
  runRegenerationJob,
  type RegenerationCounts,
  type RegenerationJobData,
} from "../../../services/media/regeneration.service.js";

/**
 * Rebuilds the renditions of every asset a policy accepted (M36 T36.4b).
 *
 * Concurrency 1, deliberately. Regenerating a library is a sustained CPU load —
 * every image decoded and re-encoded four times — and running two of them at
 * once buys nothing while making the box unusable for the requests it is
 * actually there to serve. The job is resumable, so serialising it costs
 * wall-clock and nothing else.
 *
 * Exported for direct unit testing (a Job-shaped object is enough).
 */
export async function processMediaRegeneration(
  job: Job<RegenerationJobData>,
): Promise<RegenerationCounts> {
  const counts = await runRegenerationJob(job.data, undefined, logger, {
    resumed: job.attemptsMade > 0,
  });
  logger.info({ policyId: job.data.policyId, ...counts }, "rendition regeneration finished");
  // Kept with the job, which is where the policy's page reads it (#349).
  return counts;
}

export function startMediaRegenerationWorker(): Worker {
  const worker = new Worker(QueueName.MediaRegeneration, processMediaRegeneration, {
    connection: createRedisConnection(),
    concurrency: 1,
  });

  worker.on("failed", (job, err) => {
    logger.error(
      { jobId: job?.id, policyId: job?.data?.policyId, err },
      "rendition regeneration job failed",
    );
  });

  return worker;
}
