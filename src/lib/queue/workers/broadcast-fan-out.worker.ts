import { Worker, type Job } from "bullmq";
import { createRedisConnection } from "../connection.js";
import { QueueName } from "../queue-names.js";
import { logger } from "../../logger.js";
import { failBroadcast } from "../../../repositories/notifications/broadcast.repository.js";
import { runBroadcastFanOut } from "../../../services/notifications/broadcasts/fan-out.js";
import { notifyBroadcastFailed } from "../../../services/notifications/broadcasts/settle.js";

/** What a fan-out job carries: the broadcast's id, and nothing of its content. */
export interface BroadcastFanOutJobData {
  broadcastId: string;
}

/**
 * Fans one broadcast out to its audience (M81 T81.17).
 *
 * The job is an id. Where the fan-out is, is on the broadcast's row, so a job
 * run again, after a crash or by BullMQ's own retry, resumes at the page it
 * had not finished (`fan-out.ts` says what makes that safe).
 *
 * A job that arrives before `scheduledAt` is thrown back: its delay was set
 * for that time, and one that is early is early by a clock's difference.
 *
 * Exported for direct testing (a Job-shaped object is enough).
 */
export async function processBroadcastFanOut(job: Job<BroadcastFanOutJobData>): Promise<void> {
  const result = await runBroadcastFanOut(job.data.broadcastId);
  if (result === "not_due") throw new Error("the broadcast is not due yet — requeued");
}

/**
 * A fan-out job failed. Out of attempts, the broadcast says so (it does not stay
 * `SENDING` with nothing running it) and the operator who sent it is told
 * (F-539). What had been enqueued is still sent, and is still cancellable.
 *
 * Exported for direct testing.
 */
export async function onBroadcastFanOutFailed(
  job: Job<BroadcastFanOutJobData> | undefined,
  err: Error,
): Promise<void> {
  logger.error(
    { jobId: job?.id, attemptsMade: job?.attemptsMade, error: err.message },
    "broadcast fan-out failed",
  );
  if (!job || job.attemptsMade < (job.opts.attempts ?? 1)) return;
  try {
    const failed = await failBroadcast(
      job.data.broadcastId,
      "the fan-out stopped after repeated errors; see the worker's log",
      new Date(),
    );
    if (failed) await notifyBroadcastFailed(job.data.broadcastId);
  } catch (error) {
    logger.error({ jobId: job.id, error }, "could not mark a broadcast failed");
  }
}

export function startBroadcastFanOutWorker(): Worker<BroadcastFanOutJobData> {
  const worker = new Worker<BroadcastFanOutJobData>(
    QueueName.BroadcastFanOut,
    processBroadcastFanOut,
    // Two at a time: a fan-out is a loop of pages over one audience, and what
    // paces its sends is the channel, not how many of these run.
    { connection: createRedisConnection(), concurrency: 2 },
  );

  worker.on("failed", (job, err) => {
    void onBroadcastFanOutFailed(job, err);
  });

  return worker;
}
