import { Worker, type Job } from "bullmq";
import { createRedisConnection } from "../connection.js";
import { QueueName } from "../queue-names.js";
import { logger } from "../../logger.js";
import {
  recordVerdict,
  requeueStalePendingScans,
  scanAsset,
} from "../../../services/media/scan/scan.service.js";
import { STALE_SCAN_SWEEP_JOB } from "../queues.js";

/**
 * The virus-scan worker (M60 T60.6, #208).
 *
 * `concurrency: 4` rather than the sweeps' 1 or a default: scanning is
 * per-asset and bursty, and this number is the BACKPRESSURE the milestone asks
 * for. An unbounded in-flight count against `clamd` does not fail loudly — it
 * degrades into timeouts, and a timeout is recorded as `FAILED`, which looks
 * from the outside exactly like a scanner refusing files. Capping here is what
 * keeps a busy hour from manufacturing that.
 */
const CONCURRENCY = 4;

export async function processMediaScan(job: Job<{ assetId: string }>): Promise<void> {
  // One queue, two jobs, told apart by name: a scan, and the hourly pass that
  // queues again the scans that never ran (F-198).
  if (job.name === STALE_SCAN_SWEEP_JOB) {
    await requeueStalePendingScans();
    return;
  }
  const { assetId } = job.data;
  const verdict = await scanAsset(assetId);
  // A FAILED verdict THROWS, so BullMQ retries it with the queue's backoff. A
  // clean return would burn the attempt budget on the first blip and leave the
  // asset unresolvable for good.
  if (verdict.status === "FAILED") {
    throw new Error(`media scan did not complete for ${assetId}: ${verdict.detail}`);
  }
}

export function startMediaScanWorker(): Worker {
  const worker = new Worker(QueueName.MediaScan, processMediaScan, {
    connection: createRedisConnection(),
    concurrency: CONCURRENCY,
  });

  worker.on("failed", (job, err) => {
    logger.error(
      { jobId: job?.id, attemptsMade: job?.attemptsMade, error: err.message },
      "media-scan job failed",
    );
    // 🔴 The LAST attempt is what settles the verdict at FAILED. Before that the
    // asset stays PENDING and unresolvable, which is correct: a retry is still
    // coming. `recordVerdict` has already written FAILED on each attempt — this
    // exists so the final state is unambiguous even if the last attempt threw
    // before reaching it.
    if (job && job.name !== STALE_SCAN_SWEEP_JOB && job.attemptsMade >= (job.opts.attempts ?? 1)) {
      void recordVerdict(job.data.assetId, {
        status: "FAILED",
        detail: "the scanner did not answer within the retry budget",
      });
    }
  });

  return worker;
}
