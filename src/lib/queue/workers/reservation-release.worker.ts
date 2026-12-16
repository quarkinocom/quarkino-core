import { Worker, type Job } from "bullmq";
import { createRedisConnection } from "../connection.js";
import { QueueName } from "../queue-names.js";
import { logger } from "../../logger.js";
import { isFeatureEnabled } from "../../../services/features/feature-flags.service.js";
import { releaseExpiredReservations } from "../../../repositories/cart/reservation.repository.js";
import { expireStaleDrafts } from "../../../services/order/order-desk.service.js";
import { notifyExpiringHolds } from "../../../services/cart/reservation-admin.service.js";
import { skipWhenFeatureOff } from "../../../services/features/scheduled-runs.js";
import { runWaitlistSweep } from "../../../services/inventory/waitlist.js";

/**
 * The repeatable sweep: releases every hold whose `expiresAt` has passed,
 * returning each piece to `in_stock`. Idempotent, so overlapping runs are safe.
 *
 * Drafts go first (M39 T39.1b AC4). Not because the end state differs — either
 * order leaves the draft cancelled and its pieces back on the shelf — but
 * because an expired draft is cancelled THROUGH THE WORKFLOW, and its holds are
 * then released by that transition rather than by an anonymous sweep. The
 * release stays attributable to the abandonment, which is what an operator
 * reading the order's events afterwards needs to see, and there is no window in
 * which a draft is still live with its stock already gone.
 *
 * Folded into this sweep rather than given a queue of its own because it is the
 * same concern on the same cadence: something expired, let go of what it held.
 */
export async function processReservationRelease(job: Job): Promise<void> {
  // #1278: the back-in-stock waitlist, its own schedule on this queue. A
  // restock is written in the transaction of whatever caused it, so the sweep,
  // reading what committed, is how the waitlist hears of one.
  if (job.name === "waitlist-sweep") {
    if (await skipWhenFeatureOff(job)) return;
    const notified = await runWaitlistSweep();
    if (notified > 0) logger.info({ notified }, "waitlist told of stock back in");
    return;
  }

  // A draft order is checkout's, and waits while checkout is off: the next run
  // after it is back expires every draft that is due (M72 T72.9). The stock a
  // draft's hold keeps is released below on the hold's own clock either way.
  if (await isFeatureEnabled("checkout")) {
    const drafts = await expireStaleDrafts();
    if (drafts > 0) {
      logger.info({ drafts }, "expired draft orders cancelled");
    }
  }
  const released = await releaseExpiredReservations();
  if (released > 0) {
    logger.info({ released }, "expired reservations released");
  }

  // …and tell the holders whose pieces are ABOUT to go (M39 T39.4d). Last,
  // because a hold that has already expired is released above and must not
  // then be warned about — the notice is for a deadline that is still coming.
  const warned = await notifyExpiringHolds();
  if (warned > 0) {
    logger.info({ warned }, "holders warned of an approaching expiry");
  }
}

export function startReservationReleaseWorker(): Worker {
  const worker = new Worker(QueueName.ReservationRelease, processReservationRelease, {
    connection: createRedisConnection(),
    concurrency: 1,
  });

  worker.on("failed", (job, err) => {
    logger.error(
      { jobId: job?.id, attemptsMade: job?.attemptsMade, error: err.message },
      "reservation-release job failed",
    );
  });

  return worker;
}
