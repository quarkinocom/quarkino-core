import { Worker, type Job } from "bullmq";
import { createRedisConnection } from "../connection.js";
import { QueueName } from "../queue-names.js";
import { logger } from "../../logger.js";
import {
  DELIVER_JOB,
  processDomainEventJob,
  type DeliveryJobData,
} from "../../../services/events/dispatch.js";
import { notify } from "../../../services/notifications/notify.js";

/**
 * The domain event worker (M76 T76.3): the repeatable dispatch of the outbox,
 * and one job per delivery.
 *
 * A delivery that fails is retried by the queue, with backoff. Past its last
 * attempt it is dead: the job stays in the failed set, where it can be read
 * and retried by hand, and ops are told once, by `system.event_delivery_failed`.
 * The notice carries the event, the handler and the error's own words, and
 * never the payload.
 */
/**
 * What a failed job owes: a log line always, and the ops notice once, when a
 * delivery has used its last attempt. A failure that will be retried is not
 * news; a failed dispatch is retried by its own schedule.
 */
export async function onDomainEventJobFailed(job: Job | undefined, err: Error): Promise<void> {
  if (!job) return;
  const dead = job.attemptsMade >= (job.opts.attempts ?? 1);
  logger.error(
    { jobId: job.id, name: job.name, attemptsMade: job.attemptsMade, dead, error: err.message },
    "domain event job failed",
  );
  if (!dead || job.name !== DELIVER_JOB) return;
  const data = job.data as DeliveryJobData;
  try {
    await notify("system.event_delivery_failed", {
      eventKey: data.eventKey,
      handlerKey: data.handlerKey,
      deliveryId: String(job.id),
      attempts: String(job.attemptsMade),
      error: err.message.split("\n")[0]!.slice(0, 500),
      at: new Date().toISOString(),
    });
  } catch (error) {
    logger.error(
      { jobId: job.id, error: error instanceof Error ? error.message : String(error) },
      "could not tell ops that a domain event delivery is dead",
    );
  }
}

export function startDomainEventWorker(): Worker {
  const worker = new Worker(QueueName.DomainEvents, processDomainEventJob, {
    connection: createRedisConnection(),
    // Deliveries are independent of one another, and a slow handler must not
    // hold the dispatch behind it.
    concurrency: 4,
  });

  worker.on("failed", (job, err) => {
    void onDomainEventJobFailed(job, err);
  });

  return worker;
}
