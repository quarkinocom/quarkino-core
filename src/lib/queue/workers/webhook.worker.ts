import { Worker, type Job } from "bullmq";
import { createRedisConnection } from "../connection.js";
import { QueueName } from "../queue-names.js";
import { logger } from "../../logger.js";
import { isFeatureEnabled } from "../../../services/features/feature-flags.service.js";
import {
  SEND_JOB,
  sendWebhookDelivery,
  sweepOverdueWebhookDeliveries,
  webhookBackoff,
  WebhookRetryLater,
  WEBHOOKS_FEATURE,
  type WebhookSendJobData,
} from "../../../services/webhooks/deliveries.js";

/** The repeatable job that puts back the sends of due deliveries nobody tried: its scheduler's key. */
export const SWEEP_JOB = "webhook-sweep";

/**
 * The outbound webhook worker (#1246): a `send` job is one attempt at one
 * delivery, and a `sweep` job puts back the sends that never reached the
 * queue.
 *
 * What an attempt answered is written on the delivery's row by
 * `sendWebhookDelivery`. One to be tried again is thrown back to the queue as
 * `WebhookRetryLater`, whose wait the queue's backoff takes: the same wait the
 * row records as its next attempt. The log names the row and the outcome,
 * never the payload.
 */
export async function processWebhookJob(job: Job): Promise<void> {
  if (job.name === SWEEP_JOB) {
    // A scheduled run returns while the feature it serves is off, and says so,
    // in the words `skipWhenFeatureOff` uses. That helper finds a schedule's
    // feature through the composition root, which this worker, started by the
    // kernel's manifest, may not import back (deps:check).
    if (job.repeatJobKey && !(await isFeatureEnabled(WEBHOOKS_FEATURE))) {
      logger.info(
        { schedule: job.repeatJobKey, feature: WEBHOOKS_FEATURE },
        "scheduled run skipped: the feature it serves is off",
      );
      return;
    }
    const putBack = await sweepOverdueWebhookDeliveries();
    if (putBack > 0)
      logger.warn({ putBack }, "webhook deliveries were due and not tried; sent again");
    return;
  }
  if (job.name !== SEND_JOB) {
    logger.warn({ name: job.name }, "the webhook queue got a job of a name it does not run");
    return;
  }
  const { deliveryId } = job.data as WebhookSendJobData;
  const result = await sendWebhookDelivery(deliveryId);
  if (result.outcome === "retry") {
    logger.info(
      { deliveryId, statusCode: result.statusCode, error: result.error, delayMs: result.delayMs },
      "a webhook delivery failed and is tried again",
    );
    throw new WebhookRetryLater(result.delayMs);
  }
  if (result.outcome === "failed") {
    logger.warn(
      { deliveryId, statusCode: result.statusCode, error: result.error },
      "a webhook delivery failed",
    );
  } else if (result.outcome === "skipped") {
    logger.debug({ deliveryId, reason: result.reason }, "a webhook delivery was skipped");
  }
}

export function startWebhookWorker(): Worker {
  const worker = new Worker(QueueName.Webhooks, processWebhookJob, {
    connection: createRedisConnection(),
    // Each send waits on somebody else's server, up to its timeout; a slow
    // receiver must not hold the others behind it.
    concurrency: 8,
    settings: { backoffStrategy: webhookBackoff },
  });
  worker.on("failed", (job, err) => {
    if (err instanceof WebhookRetryLater) return;
    logger.error({ jobId: job?.id, error: err.message }, "webhook job failed");
  });
  return worker;
}
