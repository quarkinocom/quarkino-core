import { Worker, type Job } from "bullmq";
import { createRedisConnection } from "../connection.js";
import { QueueName } from "../queue-names.js";
import { logger } from "../../logger.js";
import { skipWhenFeatureOff } from "../../../services/features/scheduled-runs.js";
import { runDueAutoTransitions } from "../../../services/order/workflow/auto-transition.service.js";

/**
 * The repeatable order auto-transition sweep (M29 T29.13): fires every timed
 * transition whose orders have waited long enough — an unpaid order cancelling
 * itself, say. Idempotent by construction (the sweep only selects orders still
 * in the `from` state), so overlapping runs are safe.
 */
export async function processOrderAutoTransitions(job: Job): Promise<void> {
  // Its feature's switch first, before any query (M72 T72.9).
  if (await skipWhenFeatureOff(job)) return;
  const { moved, failed } = await runDueAutoTransitions();
  if (moved || failed) logger.info({ moved, failed }, "order auto-transition sweep");
}

export function startOrderAutoTransitionWorker(): Worker {
  const worker = new Worker(QueueName.OrderAutoTransition, processOrderAutoTransitions, {
    connection: createRedisConnection(),
    concurrency: 1,
  });

  worker.on("failed", (job, err) => {
    logger.error(
      { jobId: job?.id, attemptsMade: job?.attemptsMade, error: err.message },
      "order-auto-transition job failed",
    );
  });

  return worker;
}
