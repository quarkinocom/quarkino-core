import { Worker, type Job } from "bullmq";
import { createRedisConnection } from "../connection.js";
import { QueueName } from "../queue-names.js";
import { logger } from "../../logger.js";
import type { DivisionPackJob } from "../queues.js";
import {
  failDivisionPackJob,
  runDivisionPackJob,
} from "../../../services/geo/packs/division-pack.service.js";

/**
 * Installs, updates and uninstalls division packs, one at a time. A pack is
 * applied in one transaction, so a job that dies half-way wrote nothing, and
 * its retry starts clean.
 */
export async function processDivisionPack(job: Job<DivisionPackJob>): Promise<void> {
  await runDivisionPackJob(job.data);
}

/** A failure BullMQ will not retry ends the pack's job, with why. */
export async function onDivisionPackJobFailed(
  job: Pick<Job<DivisionPackJob>, "data" | "attemptsMade" | "opts"> | undefined,
  err: Error,
): Promise<void> {
  if (!job) return;
  const final = job.attemptsMade >= (job.opts.attempts ?? 1) || /stalled/i.test(err.message);
  if (!final) return;
  await failDivisionPackJob(job.data, err.message);
}

export function startDivisionPackWorker(): Worker {
  const worker = new Worker(QueueName.DivisionPack, processDivisionPack, {
    connection: createRedisConnection(),
    concurrency: 1,
    // A pack of a few thousand places holds its transaction for seconds; the lock is renewed meanwhile.
    lockDuration: 120_000,
  });
  worker.on("failed", (job, err) => {
    logger.error(
      { jobId: job?.id, attemptsMade: job?.attemptsMade, error: err.message },
      "division-pack job failed",
    );
    onDivisionPackJobFailed(job, err).catch((cause: unknown) => {
      logger.error({ jobId: job?.id, err: cause }, "division-pack: could not end the job");
    });
  });
  return worker;
}
