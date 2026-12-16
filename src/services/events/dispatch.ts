import type { Job } from "bullmq";
import { prisma } from "../../database/prisma.js";
import { logger } from "../../lib/logger.js";
import { domainEventQueue } from "../../lib/queue/queues.js";
import type { EventDelivery } from "./define.js";
import { handlerOf, handlersOf, knownHandler } from "./registry.js";
import { enqueueWebhookSends, writeWebhookDeliveries } from "../webhooks/deliveries.js";

/**
 * The outbox's dispatcher and the delivery it enqueues (M76 T76.3).
 *
 * **Dispatch** claims undispatched rows, oldest first, with `FOR UPDATE SKIP
 * LOCKED`, so two workers never fan the same row out and neither waits for the
 * other; enqueues one delivery per enabled handler; and stamps the row. The
 * three happen in one transaction: if an enqueue fails the stamp rolls back,
 * the row is claimed again, and the deliveries already enqueued collapse onto
 * their job ids.
 *
 * **Delivery** is at least once. A delivery's id is its outbox row and its
 * handler, the same on every retry and on a redelivery after a crash, so an
 * idempotent handler keys its effect on it. A handler that throws is retried
 * with backoff, alone: each handler has its own job. Past the last attempt the
 * job stays in the queue's failed set, and ops are told (the worker).
 */

export const DISPATCH_JOB = "dispatch";
export const DELIVER_JOB = "deliver";

/** Rows claimed per pass. A pass that fills it is followed by another. */
export const DISPATCH_BATCH = 100;

/** A delivery is tried this many times, with exponential backoff from five seconds. */
export const DELIVERY_ATTEMPTS = 5;
export const DELIVERY_BACKOFF_MS = 5_000;

export interface DeliveryJobData {
  readonly outboxId: string;
  readonly eventKey: string;
  readonly handlerKey: string;
  readonly payload: unknown;
  /** ISO 8601. */
  readonly occurredAt: string;
}

/** A delivery's id. BullMQ refuses `:` in a job id, and a key holds none of `/`. */
export const deliveryIdOf = (outboxId: string, handlerKey: string): string =>
  `${outboxId}/${handlerKey}`;

interface ClaimedRow {
  id: string;
  event_key: string;
  payload: unknown;
  occurred_at: Date;
}

export interface DispatchReport {
  /** Rows claimed and stamped. */
  readonly claimed: number;
  /** Deliveries enqueued for them. */
  readonly enqueued: number;
}

/** One pass: claim up to `limit` committed rows, enqueue their deliveries, stamp them. */
export async function dispatchPending(limit = DISPATCH_BATCH): Promise<DispatchReport> {
  const { report, webhookDeliveries } = await prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<ClaimedRow[]>`
      SELECT id, event_key, payload, occurred_at
        FROM domain_event_outbox
       WHERE dispatched_at IS NULL
       ORDER BY occurred_at, id
       LIMIT ${limit}
         FOR UPDATE SKIP LOCKED`;
    if (rows.length === 0) return { report: { claimed: 0, enqueued: 0 }, webhookDeliveries: [] };
    let enqueued = 0;
    for (const row of rows) {
      for (const handler of handlersOf(row.event_key)) {
        const data: DeliveryJobData = {
          outboxId: row.id,
          eventKey: row.event_key,
          handlerKey: handler.key,
          payload: row.payload,
          occurredAt: row.occurred_at.toISOString(),
        };
        await domainEventQueue.add(DELIVER_JOB, data, {
          jobId: deliveryIdOf(row.id, handler.key),
          attempts: DELIVERY_ATTEMPTS,
          backoff: { type: "exponential", delay: DELIVERY_BACKOFF_MS },
          // A delivered job is forgotten; a dead one stays, for whoever is told.
          removeOnComplete: true,
          removeOnFail: false,
        });
        enqueued += 1;
      }
    }
    // The webhooks subscribed to these events (#1246 W4): their rows in this
    // transaction, so they exist exactly when the stamp does.
    const webhookDeliveries = await writeWebhookDeliveries(tx, rows);
    await tx.domainEventOutbox.updateMany({
      where: { id: { in: rows.map((row) => row.id) } },
      data: { dispatchedAt: new Date() },
    });
    return { report: { claimed: rows.length, enqueued }, webhookDeliveries };
  });
  // Their sends after the commit, and not inside it: a send's job carries the
  // row's id alone, and a worker that took it before the commit would find no
  // row. A send lost here (the queue unreachable) is found again by the sweep
  // of rows past their next attempt.
  await enqueueWebhookSends(webhookDeliveries);
  return report;
}

/** Passes until one comes back short of the batch: everything committed by then. */
export async function dispatchAll(): Promise<DispatchReport> {
  let claimed = 0;
  let enqueued = 0;
  for (;;) {
    const pass = await dispatchPending();
    claimed += pass.claimed;
    enqueued += pass.enqueued;
    if (pass.claimed < DISPATCH_BATCH) return { claimed, enqueued };
  }
}

/** Run one delivery's handler, where its unit is enabled. */
export async function deliver(
  data: DeliveryJobData,
  attempt: number,
  id = deliveryIdOf(data.outboxId, data.handlerKey),
): Promise<void> {
  const handler = handlerOf(data.eventKey, data.handlerKey);
  if (!handler) {
    // Enqueued while its module ran, delivered after it was switched off: the
    // module's handlers do not run (AC5). A key nobody knows is a job from a
    // build that had the handler, and is said once.
    if (!knownHandler(data.eventKey, data.handlerKey)) {
      logger.warn(
        { deliveryId: id, eventKey: data.eventKey, handlerKey: data.handlerKey },
        "a domain event delivery names a handler no unit here declares; dropped",
      );
    }
    return;
  }
  const delivery: EventDelivery = {
    id,
    eventKey: data.eventKey,
    occurredAt: new Date(data.occurredAt),
    attempt,
  };
  await handler.handle(data.payload, delivery);
}

/** The worker's processor: the repeatable dispatch, or one delivery. */
export async function processDomainEventJob(job: Job): Promise<void> {
  if (job.name === DISPATCH_JOB) {
    const report = await dispatchAll();
    if (report.claimed > 0) logger.debug(report, "domain events dispatched");
    return;
  }
  if (job.name === DELIVER_JOB) {
    await deliver(job.data as DeliveryJobData, job.attemptsMade + 1, job.id ?? undefined);
    return;
  }
  logger.warn({ name: job.name }, "the domain event queue got a job of a name it does not run");
}
