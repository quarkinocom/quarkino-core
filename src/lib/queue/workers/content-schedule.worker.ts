import { Worker, type Job } from "bullmq";
import { createRedisConnection } from "../connection.js";
import { QueueName } from "../queue-names.js";
import { logger } from "../../logger.js";
import { runDueContentSchedules } from "../../../services/content/content-schedule.service.js";

/**
 * The repeatable content-schedule sweep (M16): publishes/unpublishes every entry
 * whose schedule has fallen due. Idempotent, so overlapping runs are safe.
 */
export async function processContentSchedule(_job: Job): Promise<void> {
  const { published, unpublished, skipped, lapsedPins } = await runDueContentSchedules();
  if (published || unpublished || skipped || lapsedPins) {
    logger.info({ published, unpublished, skipped, lapsedPins }, "content schedule sweep");
  }
}

export function startContentScheduleWorker(): Worker {
  const worker = new Worker(QueueName.ContentSchedule, processContentSchedule, {
    connection: createRedisConnection(),
    concurrency: 1,
  });

  worker.on("failed", (job, err) => {
    logger.error(
      { jobId: job?.id, attemptsMade: job?.attemptsMade, error: err.message },
      "content-schedule job failed",
    );
  });

  return worker;
}
