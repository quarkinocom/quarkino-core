import type { Job, Queue } from "bullmq";
import { DELIVER_JOB, type DeliveryJobData } from "./dispatch.js";

/**
 * The dead deliveries of the domain event queue, read and retried (M76
 * IDEA-76.1).
 *
 * A delivery that used its last attempt stays in the queue's failed set, and
 * ops are told once (`system.event_delivery_failed`). This is the handle that
 * notice points at: what is dead, and the way to run it again once what broke
 * it is fixed. A handler keys its effect on the delivery's id, which a retry
 * keeps, so running one again is safe by the contract every handler is held to.
 *
 * Nothing here reads a payload out: a dead delivery is described by its event,
 * its handler and the error's first line, as the notice describes it.
 */

/** How many are read in one call: the first of a larger failed set, and the rest once those are retried. */
export const DEAD_PAGE = 500;

export interface DeadDelivery {
  /** The delivery's id: its outbox row and its handler. What `retry` takes. */
  readonly deliveryId: string;
  readonly eventKey: string;
  readonly handlerKey: string;
  readonly attempts: number;
  /** The error's first line, cut at 500 characters. */
  readonly error: string;
  /** ISO 8601: when the event was stated, and when its last attempt failed. */
  readonly occurredAt: string;
  readonly failedAt: string | null;
}

type EventQueue = Pick<Queue, "getFailed" | "getJob">;

const describe = (job: Job): DeadDelivery => {
  const data = job.data as DeliveryJobData;
  return {
    deliveryId: String(job.id),
    eventKey: data.eventKey,
    handlerKey: data.handlerKey,
    attempts: job.attemptsMade,
    error: (job.failedReason ?? "").split("\n")[0]!.slice(0, 500),
    occurredAt: data.occurredAt,
    failedAt: job.finishedOn ? new Date(job.finishedOn).toISOString() : null,
  };
};

/** The failed deliveries, oldest failure first; a failed dispatch is not one. */
async function deadJobs(queue: EventQueue, handlerKey?: string): Promise<Job[]> {
  const failed = await queue.getFailed(0, DEAD_PAGE - 1);
  return failed
    .filter((job) => job.name === DELIVER_JOB)
    .filter(
      (job) => handlerKey === undefined || (job.data as DeliveryJobData).handlerKey === handlerKey,
    )
    .sort((a, b) => (a.finishedOn ?? 0) - (b.finishedOn ?? 0));
}

export async function listDeadDeliveries(
  queue: EventQueue,
  filter: { handlerKey?: string } = {},
): Promise<DeadDelivery[]> {
  return (await deadJobs(queue, filter.handlerKey)).map(describe);
}

export interface RetryReport {
  readonly retried: readonly string[];
  /** Ids asked for that are not dead deliveries: unknown, already retried, or still running. */
  readonly notDead: readonly string[];
}

/**
 * Put dead deliveries back on the queue: the ones named, or every one (of a
 * handler, where one is given). A retried delivery has one more attempt; if it
 * fails it is dead again and ops are told again.
 */
export async function retryDeadDeliveries(
  queue: EventQueue,
  which: { deliveryIds: readonly string[] } | { all: true; handlerKey?: string },
): Promise<RetryReport> {
  const retried: string[] = [];
  const notDead: string[] = [];
  if ("all" in which) {
    for (const job of await deadJobs(queue, which.handlerKey)) {
      await job.retry("failed");
      retried.push(String(job.id));
    }
    return { retried, notDead };
  }
  for (const id of which.deliveryIds) {
    const job = await queue.getJob(id);
    if (!job || job.name !== DELIVER_JOB || !(await job.isFailed())) {
      notDead.push(id);
      continue;
    }
    await job.retry("failed");
    retried.push(id);
  }
  return { retried, notDead };
}
