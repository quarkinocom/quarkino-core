import { Worker, type Job } from "bullmq";
import { createRedisConnection } from "../connection.js";
import { QueueName } from "../queue-names.js";
import { logger } from "../../logger.js";
import {
  VISIT_JOB,
  VISIT_MERGE_JOB,
  mergeVisitsOnSignIn,
  recordVisit,
  refreshTrending,
  runVisitAggregation,
  runVisitorSaltRotation,
  type VisitMergeSignal,
  type VisitSignal,
} from "../../../services/content/visit.service.js";

/**
 * The M44 background worker: one recorded read per `record-visit` job, one
 * guest-to-account attribution per `merge-visits`, and a repeatable `sweep`
 * that folds the daily series, refreshes the trending scores and rotates the
 * visitor salt.
 *
 * The pin lapse is deliberately NOT here — it rides the content-schedule sweep
 * beside the scheduled publish and unpublish it is a sibling of.
 *
 * The read path enqueues and returns; everything that costs anything happens
 * here. That separation is the whole of T44.1a AC1 — the precedent writes a
 * counter inside its read controller, and this is the shape that does not.
 */
export async function processContentEngagement(job: Job): Promise<void> {
  if (job.name === VISIT_JOB) {
    await recordVisit(job.data as VisitSignal);
    return;
  }

  if (job.name === VISIT_MERGE_JOB) {
    const signal = job.data as VisitMergeSignal;
    await mergeVisitsOnSignIn(signal.userId, signal.address);
    return;
  }

  const { days, refreshed } = await runVisitAggregation();
  const rotated = await runVisitorSaltRotation();
  // Every sweep, not only one that folded a day (M55 T55.6): the trending
  // window slides on its own, and the interval between these runs is the
  // staleness bound the public listing declares.
  const trending = await refreshTrending();
  if (days.length > 0 || rotated) {
    logger.info({ days, refreshed, rotated, trending }, "content engagement sweep");
  }
}

export function startContentEngagementWorker(): Worker {
  const worker = new Worker(QueueName.ContentEngagement, processContentEngagement, {
    connection: createRedisConnection(),
    // One at a time: the sweep writes a cursor and rewrites cached totals, and
    // two of them racing would be two answers to the same question.
    concurrency: 1,
  });

  worker.on("failed", (job, err) => {
    logger.error(
      { jobId: job?.id, jobName: job?.name, attemptsMade: job?.attemptsMade, error: err.message },
      "content-engagement job failed",
    );
  });

  return worker;
}
