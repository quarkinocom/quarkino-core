import { Worker, type Job } from "bullmq";
import { createRedisConnection } from "../connection.js";
import { QueueName } from "../queue-names.js";
import { logger } from "../../logger.js";
import { skipWhenFeatureOff } from "../../../services/features/scheduled-runs.js";
import { runDueOrderCloses } from "../../../services/order/order-close-sweep.service.js";

/**
 * The repeatable order-close sweep (M50 T50.5b, #278): freezes finished orders
 * into a settled period once the configured window has passed.
 *
 * Idempotent by construction — the sweep only selects orders with no `closedAt`
 * and the first close moves them out of that set — so overlapping runs are safe.
 * A no-op while `order_close_after_days` is zero or unset, which is the
 * owner's manual-only setting rather than a misconfiguration.
 */
export async function processOrderCloseSweep(job: Job): Promise<void> {
  // Its feature's switch first, before any query (M72 T72.9).
  if (await skipWhenFeatureOff(job)) return;
  const { closed, failed, skippedBecause } = await runDueOrderCloses();
  if (skippedBecause) return;
  if (closed || failed) logger.info({ closed, failed }, "order close sweep");
}

export function startOrderCloseSweepWorker(): Worker {
  const worker = new Worker(QueueName.OrderCloseSweep, processOrderCloseSweep, {
    connection: createRedisConnection(),
    concurrency: 1,
  });

  worker.on("failed", (job, err) => {
    logger.error(
      { jobId: job?.id, attemptsMade: job?.attemptsMade, error: err.message },
      "order-close-sweep job failed",
    );
  });

  return worker;
}
