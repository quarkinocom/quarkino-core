import type { Job } from "bullmq";
import { logger } from "../../lib/logger.js";
import { mediaRegenerationQueue } from "../../lib/queue/queues.js";
import { withTimeout } from "../../utils/with-timeout.js";
import type { RegenerationCounts, RegenerationJobData } from "./regeneration.service.js";

/**
 * How the last rebuild of a policy's renditions stands (#349).
 *
 * Read off the queue, which knows it: no row is kept of a rebuild. So it is
 * what the queue still remembers: a finished one for a day, a failed one for
 * seven. Pressing again while one runs keeps one more for after it, which the
 * queue makes a job of only then, so until that moment this says "running".
 */
export interface RegenerationStatus {
  status: "queued" | "running" | "done" | "failed";
  requestedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  /** How it went, once it is done. */
  counts: RegenerationCounts | null;
}

const READ_TIMEOUT_MS = 2_000;

const RUNNING = ["active"] as const;
const WAITING = ["waiting", "prioritized", "delayed"] as const;

const at = (time: number | undefined): string | null =>
  time === undefined ? null : new Date(time).toISOString();

async function newestOf(
  states: Parameters<typeof mediaRegenerationQueue.getJobs>[0],
  policyId: string,
): Promise<Job<RegenerationJobData, RegenerationCounts | null> | undefined> {
  const jobs = (await mediaRegenerationQueue.getJobs(states)) as (
    Job<RegenerationJobData, RegenerationCounts | null> | undefined
  )[];
  return (
    jobs
      // One can leave the queue between its list and its body.
      .flatMap((job) => (job && job.data.policyId === policyId ? [job] : []))
      .sort((a, b) => b.timestamp - a.timestamp)[0]
  );
}

async function read(policyId: string): Promise<RegenerationStatus | null> {
  const [running, waiting, done, failed] = await Promise.all([
    newestOf([...RUNNING], policyId),
    newestOf([...WAITING], policyId),
    newestOf(["completed"], policyId),
    newestOf(["failed"], policyId),
  ]);
  const ended =
    done && failed
      ? (done.finishedOn ?? 0) >= (failed.finishedOn ?? 0)
        ? done
        : failed
      : undefined;
  const last = running ?? waiting ?? ended ?? done ?? failed;
  if (!last) return null;
  const status =
    last === running ? "running" : last === waiting ? "queued" : last === done ? "done" : "failed";
  return {
    status,
    requestedAt: new Date(last.timestamp).toISOString(),
    startedAt: status === "queued" ? null : at(last.processedOn),
    finishedAt: status === "done" || status === "failed" ? at(last.finishedOn) : null,
    // A job finished before the worker answered its counts holds none.
    counts: status === "done" ? (last.returnvalue ?? null) : null,
  };
}

/** Null: the queue remembers no rebuild. Undefined: it did not answer in time. */
export async function regenerationStatus(
  policyId: string,
): Promise<RegenerationStatus | null | undefined> {
  try {
    return await withTimeout(read(policyId), READ_TIMEOUT_MS);
  } catch (err) {
    logger.warn({ err, policyId }, "the state of a rendition rebuild could not be read");
    return undefined;
  }
}
