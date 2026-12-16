import { Worker, type Job } from "bullmq";
import { createRedisConnection } from "../connection.js";
import { QueueName } from "../queue-names.js";
import { logger } from "../../logger.js";
import { skipWhenFeatureOff } from "../../../services/features/scheduled-runs.js";
import { runCommerceOpsAlerts } from "../../../services/commerce/ops-alerts.service.js";

/**
 * The repeatable commerce ops-alert sweep (M29 T29.18): warns the ops inbox
 * about stale display exchange rates and tax rates expiring without a successor.
 * Both checks are opt-in and deduped per day, so overlapping runs are safe and
 * the whole sweep costs nothing until an owner switches an alert on.
 */
export async function processCommerceOpsAlert(job: Job): Promise<void> {
  // Its feature's switch first, before any query (M72 T72.9).
  if (await skipWhenFeatureOff(job)) return;
  const { staleRates, expiringTaxRates } = await runCommerceOpsAlerts();
  if (staleRates || expiringTaxRates) {
    logger.info({ staleRates, expiringTaxRates }, "commerce ops-alert sweep");
  }
}

export function startCommerceOpsAlertWorker(): Worker {
  const worker = new Worker(QueueName.CommerceOpsAlert, processCommerceOpsAlert, {
    connection: createRedisConnection(),
    concurrency: 1,
  });

  worker.on("failed", (job, err) => {
    logger.error(
      { jobId: job?.id, attemptsMade: job?.attemptsMade, error: err.message },
      "commerce-ops-alert job failed",
    );
  });

  return worker;
}
