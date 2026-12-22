import { logger } from "../../lib/logger.js";
import {
  failStalledTransfer,
  findStalledTransfers,
} from "../../repositories/transfer/transfer-job.repository.js";

/**
 * Ending a transfer a worker died in the middle of (F-567).
 *
 * The claim takes a job only from QUEUED, so BullMQ's redelivery of a job whose
 * worker was killed walks straight past the RUNNING row, and nothing else looks
 * for it: the requester sees "running" for ever. This sweep, on the clock of
 * the expired-file sweep, ends it as FAILED with a reason they can read.
 *
 * FAILED rather than re-queued: a run that died part-way through an IMPORT may
 * have written rows, and running it again unasked is not ours to decide; for an
 * export the requester asks again and gets a fresh file. A transfer has no
 * timeout of its own to take the bound from, so it is one fixed ceiling, well
 * above the longest run the request and transaction limits allow.
 */
export const TRANSFER_RUNNING_STALE_MS = 2 * 60 * 60 * 1000;

const SWEEP_BATCH = 200;

export interface StuckTransfersResult {
  failed: number;
}

export async function failStuckTransfers(now: Date = new Date()): Promise<StuckTransfersResult> {
  const cutoff = new Date(now.getTime() - TRANSFER_RUNNING_STALE_MS);
  let failed = 0;
  for (const job of await findStalledTransfers(cutoff, SWEEP_BATCH)) {
    // The status is in the update's WHERE: a job that finished in the instant
    // between the read and this write is left as it finished.
    if (await failStalledTransfer(job.id, now)) {
      failed += 1;
      logger.warn({ transferJobId: job.id, startedAt: job.startedAt }, "stalled transfer failed");
    }
  }
  return { failed };
}
