import type { Job } from "bullmq";

/**
 * A unit's handler for its own job on a queue another unit's worker consumes
 * (M76 T76.2). Commerce's price sample rides the kernel's reminder queue: a
 * queue has one worker, so the kernel's runs it, and the handler is commerce's,
 * declared in commerce's manifest beside its schedule. The kernel's worker
 * asks here by the job's name before its own branches, and so never imports
 * the module whose job it runs.
 *
 * The heavy half of a manifest, beside `workers`: a handler imports services,
 * and the light composition a test or a script builds must not pull the
 * service layer in (D76.4 measured that cost). So the worker process installs
 * them (`startWorker`), as it installs the schedules' features.
 */
export interface JobHandler {
  /** The queue the job rides. Another unit's: that unit's worker runs it. */
  readonly queue: string;
  /** The BullMQ job name, unique on its queue: what the schedule enqueues. */
  readonly name: string;
  /**
   * Run one job. The dispatching worker has already returned while the
   * feature the job's schedule serves is off (`skipWhenFeatureOff`).
   */
  readonly run: (job: Job) => Promise<void>;
}

interface Installed {
  /** `queue/name` → the handler an enabled unit declares. */
  readonly handlers: ReadonlyMap<string, JobHandler>;
  /** `queue/name` of a job a unit the process knows declares, enabled or not. */
  readonly known: ReadonlySet<string>;
}

let installed: Installed | undefined;

const keyOf = (queue: string, name: string) => `${queue}/${name}`;

/**
 * The worker process's handlers: its enabled units', and the names its
 * disabled ones declare, so a job of a module that is off is told apart from
 * a name nobody declares. A second install replaces the first.
 */
export function installJobHandlers(
  enabled: readonly { readonly jobs: readonly JobHandler[] }[],
  disabled: readonly { readonly jobs: readonly JobHandler[] }[] = [],
): void {
  const handlers = new Map<string, JobHandler>();
  for (const unit of enabled) {
    for (const job of unit.jobs) handlers.set(keyOf(job.queue, job.name), job);
  }
  const known = new Set(handlers.keys());
  for (const unit of disabled) {
    for (const job of unit.jobs) known.add(keyOf(job.queue, job.name));
  }
  installed = { handlers, known };
}

function current(): Installed {
  if (!installed) {
    // Where nothing is installed nothing answers, rather than a guess (M76
    // D76.4): a worker's processor runs inside `startWorker`, and a test that
    // calls one installs the units it runs.
    throw new Error(
      "No job handlers are installed: startWorker installs its units' handlers, and a test " +
        "that runs a worker's processor installs the units it composes (installJobHandlers).",
    );
  }
  return installed;
}

/** The handler an enabled unit declares for this job, or undefined. */
export function jobHandlerFor(queue: string, name: string): JobHandler | undefined {
  return current().handlers.get(keyOf(queue, name));
}

/** Whether a unit the process knows declares this job, running here or not. */
export function isKnownJob(queue: string, name: string): boolean {
  return current().known.has(keyOf(queue, name));
}
