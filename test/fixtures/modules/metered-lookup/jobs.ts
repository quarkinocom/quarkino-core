import { Queue, Worker } from "bullmq";
import { createRedisConnection } from "../../../../src/lib/queue/connection.js";
import { skipWhenFeatureOff } from "../../../../src/services/features/scheduled-runs.js";
import { purgeOldLookups } from "./lookup.service.js";
import { LOOKUP_QUEUE, PURGE_JOB, STREAM_JOB } from "./queue.js";
import { produceLookupAnswer } from "./stream.js";

/**
 * Work that happens on a clock: a queue of the module's own, the worker that
 * reads it, and the schedule that fills it.
 *
 * The API process never runs a job. The worker process starts `startLookupWorker`
 * where the module is enabled, and installs the schedule at every start, which
 * is why installing it must be idempotent.
 */

export { LOOKUP_QUEUE, PURGE_JOB } from "./queue.js";

/** What the worker did, for a test to read. */
export const lookupJobRuns: Array<{ name: string; purged: number }> = [];

export function startLookupWorker(): Worker {
  return new Worker(
    LOOKUP_QUEUE,
    async (job) => {
      // A scheduled run asks its feature's switch first: off means do nothing.
      if (await skipWhenFeatureOff(job)) return;
      if (job.name === PURGE_JOB) {
        lookupJobRuns.push({ name: job.name, purged: await purgeOldLookups() });
      }
      if (job.name === STREAM_JOB) {
        // The queue counts the runs: the first is attempt 1, and the last is
        // the one after which nobody tries again (step 10b).
        const attempt = job.attemptsMade + 1;
        await produceLookupAnswer({
          lookupId: (job.data as { lookupId: string }).lookupId,
          attempt,
          lastAttempt: attempt >= (job.opts.attempts ?? 1),
        });
      }
    },
    { connection: createRedisConnection() },
  );
}

export async function installLookupPurge(): Promise<void> {
  const queue = new Queue(LOOKUP_QUEUE, { connection: createRedisConnection() });
  try {
    await queue.upsertJobScheduler(PURGE_JOB, { every: 24 * 60 * 60 * 1000 }, { name: PURGE_JOB });
  } finally {
    await queue.close();
  }
}
