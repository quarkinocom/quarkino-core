import { Queue } from "bullmq";
import { createRedisConnection } from "../../../../src/lib/queue/connection.js";

/**
 * The module's queue, as the API process holds it: a handle to add jobs with.
 * The worker that reads it is in `jobs.ts`, and runs in the worker process.
 */

/** The queue's name is a Redis key and has one owner: never rename it. */
export const LOOKUP_QUEUE = "metered-lookup";
export const STREAM_JOB = "stream-lookup";
/** The scheduled purge: its job's name, and the subject of the audit row it writes. */
export const PURGE_JOB = "purge-old-lookups";

/** How many times the queue runs a streamed lookup's job before the lookup has failed. */
export const STREAM_ATTEMPTS = 2;

let queue: Queue | null = null;

/** One handle per process, made when first needed: a process that enqueues nothing opens nothing. */
function lookupQueue(): Queue {
  queue ??= new Queue(LOOKUP_QUEUE, { connection: createRedisConnection() });
  return queue;
}

export async function enqueueStreamedLookup(lookupId: string): Promise<void> {
  await lookupQueue().add(
    STREAM_JOB,
    { lookupId },
    {
      // The lookup's id is the job's: enqueued twice, it runs once.
      jobId: `stream-${lookupId}`,
      attempts: STREAM_ATTEMPTS,
      backoff: { type: "fixed", delay: 1_000 },
      removeOnComplete: true,
      removeOnFail: 100,
    },
  );
}

/** For a test, and for a process that is shutting down. */
export async function closeLookupQueue(): Promise<void> {
  const open = queue;
  queue = null;
  await open?.close();
}

/** Test seam: forget every job that is waiting. */
export async function drainLookupQueue(): Promise<void> {
  await lookupQueue().obliterate({ force: true });
}
