import { Worker, type Job } from "bullmq";
import { createRedisConnection } from "../connection.js";
import { QueueName } from "../queue-names.js";
import { logger } from "../../logger.js";
import { sweepExpiredGrants } from "../../../services/authz/grant-sweep.service.js";

/**
 * The repeatable expired-grant sweep (#150): removes role assignments and
 * memberships whose end date has passed, and records each removal.
 *
 * A tidy-up, not the enforcement — `liveGrantFilter` already stops an expired
 * grant from resolving to anything at the instant it expires, so a run that
 * fails costs housekeeping rather than access. Idempotent, so overlapping runs
 * are safe.
 */
export async function processGrantExpiry(_job: Job): Promise<void> {
  const swept = await sweepExpiredGrants();
  if (swept.assignments > 0 || swept.memberships > 0) {
    logger.info(swept, "expired-grant sweep");
  }
}

export function startGrantExpiryWorker(): Worker {
  const worker = new Worker(QueueName.GrantExpiry, processGrantExpiry, {
    connection: createRedisConnection(),
    concurrency: 1,
  });

  worker.on("failed", (job, err) => {
    logger.error(
      { jobId: job?.id, attemptsMade: job?.attemptsMade, error: err.message },
      "grant-expiry job failed",
    );
  });

  return worker;
}
