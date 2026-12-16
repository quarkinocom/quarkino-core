import type { TransferJob } from "../../generated/prisma/client.js";
import { findTransferJobById } from "../../repositories/transfer/transfer-job.repository.js";
import { ConflictError, JobFailedError } from "../../utils/app-error.js";

/**
 * The short wait that keeps a pre-existing export URL returning a FILE
 * (M42 T42.1g AC6–AC8, D42.2).
 *
 * ## Why an existing route waits at all
 *
 * D42.2 made every export a job, which is right — the synchronous path it
 * replaces had no bound, so a form that outgrew the request timeout stopped
 * working with no warning and no way back. But `GET .../submissions/export`
 * already exists and already returns a CSV, and an integration that has always
 * received a file must not start receiving JSON because we improved the
 * internals.
 *
 * So the old URL enqueues, waits briefly, and returns the file if the job
 * finished inside the window. A caller whose form is the size it has always
 * been keeps getting a file; a caller whose form has grown past the window gets
 * the job and polls — which is the case that used to hang until the request
 * timed out and produce nothing at all. Nobody is worse off and the unbounded
 * case is fixed.
 *
 * ## The window is short on purpose
 *
 * Long enough for the sizes this endpoint has always served, and well short of
 * any request timeout: the point is to stop holding a connection open for an
 * unbounded amount of work, and a generous wait would reintroduce exactly that
 * while looking like a compromise.
 */

/** How long the old URL waits before answering with the job instead. */
export const INLINE_WAIT_MS = 3_000;

/** How often the wait re-reads the job. Cheap: a primary-key read. */
const POLL_INTERVAL_MS = 100;

/** A job is finished when it will not change again on its own. */
function isSettled(job: TransferJob): boolean {
  return job.status === "READY" || job.status === "FAILED" || job.status === "CANCELLED";
}

/**
 * Wait up to {@link INLINE_WAIT_MS} for a job to settle.
 *
 * Returns the job either way — settled or not — so the caller decides what to
 * do with a job still running, rather than this function inventing a timeout
 * error for something that has not failed.
 */
export async function waitForTransferJob(
  jobId: string,
  budgetMs: number = INLINE_WAIT_MS,
  now: () => number = Date.now,
): Promise<TransferJob | null> {
  const deadline = now() + budgetMs;
  for (;;) {
    const job = await findTransferJobById(jobId);
    if (!job || isSettled(job)) return job;
    if (now() >= deadline) return job;
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
}

/**
 * What an inline export answers when its job settled WITHOUT a file (#1143).
 *
 * The two callers used to answer 202 for everything that was not a file: a
 * job still running, and a job that had already FAILED or been cancelled. 202
 * is true only of the first. The other two are finished, and a caller told to
 * poll for them polls for a file that will never exist. #1134's benchmark
 * received 202 twenty times out of twenty from an export that failed every
 * time, and counted them as successes.
 *
 * - FAILED → 500 {@link JobFailedError}, naming the job.
 * - CANCELLED → 409: somebody stopped it, which is a state rather than a fault.
 * - Anything else (still queued or running, or no job) returns, and the caller
 *   answers 202 with the handle.
 */
export function refuseUnproducedJob(job: TransferJob | null): void {
  if (job?.status === "FAILED") {
    throw new JobFailedError(job.id, { messageKey: "transfer.inline_export_failed" });
  }
  if (job?.status === "CANCELLED") {
    throw new ConflictError({
      messageKey: "transfer.inline_export_cancelled",
      params: { jobId: job.id },
    });
  }
}
