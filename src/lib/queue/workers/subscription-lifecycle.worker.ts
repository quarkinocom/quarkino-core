import { Worker, type Job } from "bullmq";
import { createRedisConnection } from "../connection.js";
import { QueueName } from "../queue-names.js";
import { logger } from "../../logger.js";
import { sweepSubscriptionLifecycle } from "../../../services/membership/subscription.service.js";
import { sweepRenewals } from "../../../services/membership/renewal.service.js";

/**
 * The repeatable subscription sweep: renewals first (M48 T48.4b), then the
 * lifecycle — active past its end into grace, and grace that has run out into
 * expired (M48 T48.3b).
 *
 * ONE worker for both, extending T48.3b's sweep rather than running a second
 * beside it. They are the same concern on the same cadence, and separating them
 * would mean two schedulers whose relative order nobody controls — which is
 * exactly the thing that puts a renewing member into grace.
 *
 * Idempotent, so overlapping runs are safe — each transition is a conditional
 * update whose `where` clause names the state it is moving out of, so two
 * workers racing the same subscription both issue an UPDATE and exactly one
 * matches a row.
 *
 * `concurrency: 1`, following the reservation sweep. Not for correctness — the
 * conditional updates make concurrent runs safe on their own — but because a
 * sweep that overlaps itself does the same page twice and gains nothing for it.
 */
export async function processSubscriptionLifecycle(_job: Job): Promise<void> {
  // Renewals FIRST, and the order is the point (M48 T48.4b). A subscription
  // that renews successfully never reaches the lifecycle sweep at all: its end
  // date moves forward before anything looks at whether it has passed. Running
  // the sweep first would put a renewing member into grace for the minutes
  // between the two, and send them the notice that goes with it.
  const renewals = await sweepRenewals();
  if (renewals.attempted > 0) {
    logger.info(renewals, "membership renewals attempted");
  }

  const outcome = await sweepSubscriptionLifecycle();
  if (outcome.enteredGrace > 0 || outcome.expired > 0) {
    logger.info(outcome, "subscription lifecycle swept");
  }
}

export function startSubscriptionLifecycleWorker(): Worker {
  const worker = new Worker(QueueName.SubscriptionLifecycle, processSubscriptionLifecycle, {
    connection: createRedisConnection(),
    concurrency: 1,
  });

  worker.on("failed", (job, err) => {
    logger.error(
      { jobId: job?.id, attemptsMade: job?.attemptsMade, error: err.message },
      "subscription-lifecycle job failed",
    );
  });

  return worker;
}
