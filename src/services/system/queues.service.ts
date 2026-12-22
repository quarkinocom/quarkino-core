import type { Job, Queue } from "bullmq";
import { queueNamed } from "../../lib/queue/queues.js";
import type { ModuleSelection } from "../../modules/selection.js";
import { ConflictError, NotFoundError, ServiceUnavailableError } from "../../utils/app-error.js";
import { maskInText } from "../../utils/mask-address.js";
import { TimedOutError, withTimeout } from "../../utils/with-timeout.js";
import { pageMeta, resolvePage, type PageRequest } from "../../utils/pagination.js";

/**
 * The background queues, read and retried at the desk (D9 of #1470).
 *
 * The queues are the ones this app's units start a worker for: a disabled
 * module's queue has nobody to run what is put back on it.
 *
 * 🔒 A job's data is never read out. It is whatever the enqueuer needed, a
 * person's address among it, so a job is described by its name, its counts and
 * the error's first line, as the dead deliveries are (`events/dead.ts`). Nor is
 * its stack: it says nothing the first line and the log do not.
 */

/** An error is free text, and as long as whatever threw it made it. */
const ERROR_MAX_CHARS = 500;

/** The queues' connections wait for a Redis that is away; a screen does not. */
const READ_TIMEOUT_MS = 3000;

export interface QueueReport {
  readonly name: string;
  /** The kernel or the module whose worker consumes it. */
  readonly owner: string;
  readonly paused: boolean;
  readonly counts: {
    readonly waiting: number;
    readonly active: number;
    readonly delayed: number;
    readonly failed: number;
  };
  /** When the oldest job still waiting was put on the queue, or null with none. */
  readonly oldestWaitingAt: string | null;
}

export interface FailedJob {
  readonly id: string;
  readonly name: string;
  readonly attempts: number;
  readonly error: string;
  readonly createdAt: string;
  readonly failedAt: string | null;
}

const ownedQueues = (selection: ModuleSelection) =>
  selection.units
    .flatMap((unit) => unit.workers.map((worker) => ({ name: worker.queue, owner: unit.id })))
    .sort((a, b) => a.name.localeCompare(b.name));

function queueOrNotFound(selection: ModuleSelection, name: string): Queue {
  if (!ownedQueues(selection).some((queue) => queue.name === name)) {
    throw new NotFoundError({ messageKey: "system.queue_not_found" });
  }
  return queueNamed(name);
}

/**
 * The first line that says something: a database error's first line is empty.
 * A refusal often quotes the address it refused, so addresses in it are masked.
 */
const firstLine = (text: string | undefined): string =>
  (text ?? "")
    .split("\n")
    .map((line) => line.trim())
    .find(Boolean)
    ?.slice(0, ERROR_MAX_CHARS) ?? "";

const describe = (job: Job): FailedJob => ({
  id: String(job.id),
  name: job.name,
  attempts: job.attemptsMade,
  error: maskInText(firstLine(job.failedReason), "") ?? "",
  createdAt: new Date(job.timestamp).toISOString(),
  failedAt: job.finishedOn ? new Date(job.finishedOn).toISOString() : null,
});

/**
 * Run a read or a write of a queue's Redis within the bound, and answer 503
 * `system.queues_unavailable` when Redis does not answer in it (F-329). Every
 * call of this screen goes through it: the connections of a queue wait for a
 * Redis that is away without end, and a request must not.
 */
async function withinBound<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await withTimeout(work(), READ_TIMEOUT_MS);
  } catch (error) {
    if (!(error instanceof TimedOutError)) throw error;
    throw new ServiceUnavailableError({ messageKey: "system.queues_unavailable" });
  }
}

export function listQueues(selection: ModuleSelection): Promise<QueueReport[]> {
  return withinBound(() => readQueues(selection));
}

function readQueues(selection: ModuleSelection): Promise<QueueReport[]> {
  return Promise.all(
    ownedQueues(selection).map(async ({ name, owner }) => {
      const queue = queueNamed(name);
      const [counts, paused, oldest] = await Promise.all([
        queue.getJobCounts("waiting", "prioritized", "active", "delayed", "failed"),
        queue.isPaused(),
        queue.getJobs(["waiting"], 0, 0, true),
      ]);
      const first = oldest[0];
      return {
        name,
        owner,
        paused,
        counts: {
          waiting: (counts.waiting ?? 0) + (counts.prioritized ?? 0),
          active: counts.active ?? 0,
          delayed: counts.delayed ?? 0,
          failed: counts.failed ?? 0,
        },
        oldestWaitingAt: first ? new Date(first.timestamp).toISOString() : null,
      };
    }),
  );
}

/** A queue's failed jobs, newest failure first: they are kept seven days. */
export async function listFailedJobs(selection: ModuleSelection, name: string, input: PageRequest) {
  const queue = queueOrNotFound(selection, name);
  const page = resolvePage(input);
  const [jobs, total] = await withinBound(() =>
    Promise.all([queue.getFailed(page.skip, page.skip + page.take - 1), queue.getFailedCount()]),
  );
  // A job can leave the set between the two reads, and reads back as nothing.
  return { jobs: jobs.filter(Boolean).map(describe), ...pageMeta(total, page) };
}

/**
 * Put one failed job back on its queue, for one more attempt: if that fails it
 * is in the list again. Answers the job as it stood, for the audit entry.
 */
export function retryFailedJob(selection: ModuleSelection, name: string, jobId: string) {
  const queue = queueOrNotFound(selection, name);
  return withinBound(() => retryInQueue(queue, jobId));
}

async function retryInQueue(queue: Queue, jobId: string) {
  const job = (await queue.getJob(jobId)) as Job | undefined;
  if (!job) throw new NotFoundError({ messageKey: "system.job_not_found" });
  const failed = describe(job);
  if (!(await job.isFailed())) throw notFailed();
  try {
    await job.retry("failed");
  } catch (error) {
    // Two operators at once: the second finds the job moved or gone.
    if (await job.isFailed()) throw error;
    throw notFailed();
  }
  return failed;
}

const notFailed = () => new ConflictError({ messageKey: "system.job_not_failed" });
