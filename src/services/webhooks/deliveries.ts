import type { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../database/prisma.js";
import { isPolicyRefusal, OutboundRefusedError, safeFetch } from "../../lib/http/safe-fetch.js";
import { webhookQueue } from "../../lib/queue/queues.js";
import { logger } from "../../lib/logger.js";
import { isFeatureEnabled } from "../features/feature-flags.service.js";
import { notify } from "../notifications/notify.js";
import { signingSecrets, webhookBody, webhookHeaders } from "./signing.js";
import { publishedEvent } from "../events/registry.js";

/**
 * Outbound webhook deliveries (#1246 T3; W4, W5, W7 of
 * `docs/milestones/1246-outbound-webhooks.md`).
 *
 * **Made where the outbox is dispatched.** `writeWebhookDeliveries` runs in
 * the dispatcher's own transaction, beside the handler jobs: one row per
 * enabled subscription to the event, unique on the event and the
 * subscription, with a copy of the payload, because the outbox row is pruned
 * once dispatched. A row therefore exists exactly when its event committed,
 * and a pass claimed again after a rollback makes no second row.
 *
 * **Sent by the worker, one row at a time.** `sendWebhookDelivery` signs the
 * envelope and posts it through `safeFetch`, the process's one way out, which
 * judges the resolved address inside the socket's own lookup and never follows
 * a redirect on a POST. The row is the truth: each attempt writes what it
 * answered, as a status code and the first line of an error, never the body.
 */

export const WEBHOOKS_FEATURE = "webhooks";

/** The one job name on the webhook queue. */
export const SEND_JOB = "send";

/**
 * How long a receiver has to answer. Standard Webhooks asks 15 to 30 seconds;
 * GitHub waits 10. The shorter end: a receiver should answer first and work after.
 */
export const WEBHOOK_REQUEST_TIMEOUT_MS = 15_000;

/** What of a receiver's answer is read: none of its body, and this much is drained. */
const RESPONSE_BYTES = 16 * 1024;

const ERROR_MAX = 500;

export const DELIVERY_STATUSES = ["PENDING", "DELIVERED", "FAILED"] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

export interface WebhookSendJobData {
  readonly deliveryId: string;
}

/** A send's job id: the row, and the re-send it is, so a re-send is a new job. */
export const sendJobIdOf = (deliveryId: string, resends = 0): string =>
  resends === 0 ? `webhook-${deliveryId}` : `webhook-${deliveryId}-r${resends}`;

/** An outbox row as the dispatcher claimed it. */
export interface DispatchedEvent {
  readonly id: string;
  readonly event_key: string;
  readonly payload: unknown;
  readonly occurred_at: Date;
}

/**
 * The deliveries of a dispatch pass, written in its transaction: one per
 * enabled subscription to each event. Answers the ids of the rows it made, and
 * nothing for a pair that already has one. Nothing while the feature is off.
 */
export async function writeWebhookDeliveries(
  tx: Prisma.TransactionClient,
  events: readonly DispatchedEvent[],
): Promise<string[]> {
  // An internal event is on the domain bus only, whatever a stored row names.
  const sent = events.filter((event) => publishedEvent(event.event_key) !== undefined);
  if (sent.length === 0 || !(await isFeatureEnabled(WEBHOOKS_FEATURE))) return [];
  const keys = [...new Set(sent.map((event) => event.event_key))];
  const subscriptions = await tx.webhookSubscription.findMany({
    where: { enabled: true, events: { hasSome: keys } },
    select: { id: true, events: true },
    orderBy: { id: "asc" },
  });
  // Due now: the sweep finds a row whose send never reached the queue by it.
  const due = new Date();
  const data = sent.flatMap((event) =>
    subscriptions
      .filter((subscription) => subscription.events.includes(event.event_key))
      .map((subscription) => ({
        subscriptionId: subscription.id,
        eventId: event.id,
        eventKey: event.event_key,
        payload: event.payload as Prisma.InputJsonValue,
        occurredAt: event.occurred_at,
        nextAttemptAt: due,
      })),
  );
  if (data.length === 0) return [];
  const made = await tx.webhookDelivery.createManyAndReturn({
    data,
    skipDuplicates: true,
    select: { id: true },
  });
  return made.map((row) => row.id);
}

/** One attempt in ten is the last: the schedule below has nine waits. */
export const WEBHOOK_MAX_ATTEMPTS = 10;

/**
 * The wait after each failed attempt before the next (W5): the example
 * schedule of Standard Webhooks, about three days in all. Index 0 is the wait
 * after the first attempt.
 */
export const WEBHOOK_RETRY_DELAYS_MS: readonly number[] = Object.freeze([
  5_000,
  5 * 60_000,
  30 * 60_000,
  2 * 3_600_000,
  5 * 3_600_000,
  10 * 3_600_000,
  14 * 3_600_000,
  20 * 3_600_000,
  24 * 3_600_000,
]);

/** Each wait is moved by up to a tenth either way, so a receiver's outage is not met by a herd. */
export const RETRY_JITTER = 0.1;

/** The longest a receiver's `Retry-After` can push a retry: the schedule's longest wait. */
export const LONGEST_WAIT_MS = 24 * 3_600_000;

/** A subscription that has answered nothing but failures for this long is switched off (W6). */
export const SWITCH_OFF_AFTER_MS = 3 * 24 * 3_600_000;

/** How late a due delivery may be before the sweep enqueues its send again. */
export const SWEEP_GRACE_MS = 2 * 60_000;

/** Rows a sweep looks at in one pass. */
const SWEEP_BATCH = 500;

/** The event an operator is told by when the system switches a subscription off. */
export const SUBSCRIPTION_DISABLED_EVENT = "webhook_subscription.disabled";

/** The wait before attempt `attempt + 1`, after attempt `attempt` failed. */
export function retryDelayMs(
  attempt: number,
  retryAfterMs: number | null = null,
  random: () => number = Math.random,
): number {
  const base = WEBHOOK_RETRY_DELAYS_MS[Math.min(attempt, WEBHOOK_RETRY_DELAYS_MS.length) - 1]!;
  const jittered = Math.round(base * (1 + (random() * 2 - 1) * RETRY_JITTER));
  return retryAfterMs === null
    ? jittered
    : Math.min(Math.max(jittered, retryAfterMs), LONGEST_WAIT_MS);
}

/** A `Retry-After` in milliseconds from `now`: whole seconds, or an HTTP date. */
export function retryAfterMsOf(value: string | undefined, now: Date): number | null {
  if (value === undefined) return null;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const at = Date.parse(trimmed);
  return Number.isFinite(at) && at > now.getTime() ? at - now.getTime() : null;
}

/** Put a send on the queue for one delivery, as its `resends`-th re-send. */
export async function enqueueWebhookSend(deliveryId: string, resends = 0): Promise<void> {
  const data: WebhookSendJobData = { deliveryId };
  await webhookQueue.add(SEND_JOB, data, {
    jobId: sendJobIdOf(deliveryId, resends),
    // The row decides when it is tried again and when it stops; the job's own
    // count only bounds a job the sweep put back.
    attempts: WEBHOOK_MAX_ATTEMPTS,
    backoff: { type: "webhook" },
    // The row keeps what happened; the job is forgotten either way.
    removeOnComplete: true,
    removeOnFail: true,
  });
}

/** Put a send on the queue for each new delivery. */
export async function enqueueWebhookSends(deliveryIds: readonly string[]): Promise<void> {
  for (const deliveryId of deliveryIds) await enqueueWebhookSend(deliveryId);
}

/**
 * Thrown by the worker for a send to be tried again: the queue waits
 * `delayMs`, the same wait the row records as its next attempt.
 */
export class WebhookRetryLater extends Error {
  constructor(readonly delayMs: number) {
    super(`a webhook delivery is tried again in ${delayMs} ms`);
    this.name = "WebhookRetryLater";
  }
}

/** The queue's backoff for a send: the wait the attempt chose. */
export function webhookBackoff(_attemptsMade: number, _type?: string, err?: Error): number {
  return err instanceof WebhookRetryLater ? err.delayMs : WEBHOOK_RETRY_DELAYS_MS[0]!;
}

// --- sending ----------------------------------------------------------------------

export interface SendDependencies {
  /** The way out. Tests pass a stub; nothing else does. */
  readonly fetch?: typeof safeFetch;
  readonly now?: Date;
  /** The jitter's dice. */
  readonly random?: () => number;
}

export type SendOutcome =
  | { readonly outcome: "delivered"; readonly statusCode: number }
  | {
      readonly outcome: "retry";
      readonly statusCode: number | null;
      readonly error: string;
      readonly delayMs: number;
    }
  | {
      readonly outcome: "failed";
      readonly statusCode: number | null;
      readonly error: string;
      /** False for what would refuse again; true for a failure past the last attempt. */
      readonly retryable: boolean;
    }
  | { readonly outcome: "skipped"; readonly reason: string };

interface Answer {
  readonly delivered: boolean;
  readonly statusCode: number | null;
  readonly error: string | null;
  readonly retryable: boolean;
  readonly retryAfter?: string;
}

const firstLine = (text: string) => (text.split("\n")[0] ?? "").slice(0, ERROR_MAX);

/** One attempt at the request itself: what the receiver answered, or why there was no answer. */
async function attempt(
  url: string,
  body: string,
  headers: Record<string, string>,
  fetcher: typeof safeFetch,
): Promise<Answer> {
  const refused = (error: string): Answer => ({
    delivered: false,
    statusCode: null,
    error,
    retryable: false,
  });
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return refused("the URL is not one");
  }
  // The write path refuses anything else (W7); a row that holds one anyway is
  // not sent in the clear.
  if (parsed.protocol !== "https:") return refused("the URL is not https");
  try {
    const response = await fetcher(url, {
      method: "POST",
      body,
      headers,
      timeoutMs: WEBHOOK_REQUEST_TIMEOUT_MS,
      maxResponseBytes: RESPONSE_BYTES,
    });
    if (response.status >= 200 && response.status < 300) {
      return { delivered: true, statusCode: response.status, error: null, retryable: false };
    }
    // A 3xx is a failure, and is not followed: the receiver's URL is to be
    // updated, not chased with a signed body (Standard Webhooks; Stripe). A 410
    // says the endpoint is gone: it is not asked again.
    return {
      delivered: false,
      statusCode: response.status,
      error: `answered ${response.status}`,
      retryable: response.status !== 410,
      ...(response.status === 429 || response.status === 503
        ? { retryAfter: response.retryAfter }
        : {}),
    };
  } catch (error) {
    if (isPolicyRefusal(error)) return refused(firstLine(`refused: ${error.reason}`));
    const message =
      error instanceof OutboundRefusedError
        ? error.reason
        : error instanceof Error
          ? error.message
          : String(error);
    return { delivered: false, statusCode: null, error: firstLine(message), retryable: true };
  }
}

/** Switch a subscription off for the system's reason, once, and tell the operators. */
async function switchOff(
  subscription: { id: string; url: string; description: string | null },
  reason: "gone" | "failing",
  failingSince: Date,
  now: Date,
): Promise<void> {
  const { count } = await prisma.webhookSubscription.updateMany({
    where: { id: subscription.id, enabled: true },
    data: { enabled: false, disabledReason: reason, disabledAt: now },
  });
  if (count === 0) return;
  try {
    await notify(SUBSCRIPTION_DISABLED_EVENT, {
      subscriptionId: subscription.id,
      // The host and no more: a URL may carry a receiver's token in its path or query.
      host: new URL(subscription.url).host,
      description: subscription.description ?? "",
      reason:
        reason === "gone"
          ? "the receiver answered 410 Gone"
          : "it has answered nothing but failures for three days",
      failingSince: failingSince.toISOString(),
      at: now.toISOString(),
    });
  } catch (error) {
    logger.error(
      {
        subscriptionId: subscription.id,
        error: error instanceof Error ? error.message : String(error),
      },
      "could not tell the operators that a webhook subscription was switched off",
    );
  }
}

/**
 * Make one attempt at a delivery, and write what it answered on its row and on
 * its subscription. The attempt is the row's next (`attempts + 1`), whichever
 * job runs it.
 *
 * - A 2xx is delivered.
 * - A failure that may succeed later, before the last attempt, leaves the row
 *   pending with its next attempt, the schedule's wait (or a receiver's
 *   `Retry-After` on a 429 or 503, up to a day): the caller has the queue wait
 *   that long.
 * - Anything else closes the row as failed: the last attempt, our own policy
 *   refusing the address, a URL that is not https, a 410 (which also switches
 *   the subscription off).
 * - A subscription that has had nothing but failures for three days is
 *   switched off, and the operators are told.
 *
 * Skipped, and nothing written, for a row that is gone or was delivered
 * already; a row whose subscription or feature is off is closed as failed
 * without a request.
 */
export async function sendWebhookDelivery(
  deliveryId: string,
  deps: SendDependencies = {},
): Promise<SendOutcome> {
  const now = deps.now ?? new Date();
  const row = await prisma.webhookDelivery.findUnique({
    where: { id: deliveryId },
    include: { subscription: true },
  });
  if (!row) return { outcome: "skipped", reason: "no such delivery" };
  if (row.status !== "PENDING") return { outcome: "skipped", reason: `it is ${row.status}` };

  const off = !(await isFeatureEnabled(WEBHOOKS_FEATURE))
    ? "webhooks are switched off"
    : !row.subscription.enabled
      ? "the subscription is switched off"
      : null;
  if (off) {
    await prisma.webhookDelivery.updateMany({
      where: { id: row.id, status: "PENDING" },
      data: { status: "FAILED", lastError: off, nextAttemptAt: null },
    });
    return { outcome: "failed", statusCode: null, error: off, retryable: false };
  }

  const body = webhookBody({
    type: row.eventKey,
    timestamp: row.occurredAt.toISOString(),
    data: row.payload,
  });
  const headers = webhookHeaders(
    { id: row.eventId, timestamp: Math.floor(now.getTime() / 1000), body },
    signingSecrets(row.subscription, now),
  );
  const answer = await attempt(row.subscription.url, body, headers, deps.fetch ?? safeFetch);
  const attemptNumber = row.attempts + 1;

  // Each write is conditional on the row as this attempt read it: pending, at
  // this count. A second attempt at the same row (a re-send beside a retry, a
  // stalled job run again) writes nothing over the first's answer.
  const asRead = { id: row.id, status: "PENDING", attempts: row.attempts };
  const lost: SendOutcome = { outcome: "skipped", reason: "another attempt wrote it first" };

  if (answer.delivered) {
    const wrote = await prisma.$transaction(async (tx) => {
      const { count } = await tx.webhookDelivery.updateMany({
        where: asRead,
        data: {
          status: "DELIVERED",
          attempts: attemptNumber,
          lastAttemptAt: now,
          lastStatusCode: answer.statusCode,
          lastError: null,
          nextAttemptAt: null,
          deliveredAt: now,
        },
      });
      if (count === 0) return false;
      await tx.webhookSubscription.update({
        where: { id: row.subscriptionId },
        data: { lastSuccessAt: now, failingSince: null },
      });
      return true;
    });
    return wrote ? { outcome: "delivered", statusCode: answer.statusCode! } : lost;
  }

  const again = answer.retryable && attemptNumber < WEBHOOK_MAX_ATTEMPTS;
  const delayMs = again
    ? retryDelayMs(attemptNumber, retryAfterMsOf(answer.retryAfter, now), deps.random)
    : null;
  const error = answer.error ?? "failed";
  const wrote = await prisma.$transaction(async (tx) => {
    const { count } = await tx.webhookDelivery.updateMany({
      where: asRead,
      data: {
        status: again ? "PENDING" : "FAILED",
        attempts: attemptNumber,
        lastAttemptAt: now,
        lastStatusCode: answer.statusCode,
        lastError: error,
        nextAttemptAt: delayMs === null ? null : new Date(now.getTime() + delayMs),
      },
    });
    if (count === 0) return false;
    // Since when it fails: kept from the first failure after its last 2xx.
    await tx.webhookSubscription.updateMany({
      where: { id: row.subscriptionId, failingSince: null },
      data: { failingSince: now },
    });
    return true;
  });
  if (!wrote) return lost;

  const failingSince = row.subscription.failingSince ?? now;
  if (answer.statusCode === 410) {
    await switchOff(row.subscription, "gone", failingSince, now);
  } else if (now.getTime() - failingSince.getTime() >= SWITCH_OFF_AFTER_MS) {
    await switchOff(row.subscription, "failing", failingSince, now);
  }

  return delayMs === null
    ? {
        outcome: "failed",
        statusCode: answer.statusCode,
        error,
        retryable: answer.retryable,
      }
    : { outcome: "retry", statusCode: answer.statusCode, error, delayMs };
}

// --- the sweep ------------------------------------------------------------------

/**
 * Put back the send of every delivery that is due and was not tried: one whose
 * send never reached the queue (the queue was unreachable after the dispatch
 * committed), or whose job was lost. A send already on the queue has the same
 * job id, and the queue ignores the second. Answers how many it put back.
 */
export async function sweepOverdueWebhookDeliveries(now: Date = new Date()): Promise<number> {
  if (!(await isFeatureEnabled(WEBHOOKS_FEATURE))) return 0;
  const overdue = await prisma.webhookDelivery.findMany({
    where: { status: "PENDING", nextAttemptAt: { lt: new Date(now.getTime() - SWEEP_GRACE_MS) } },
    select: { id: true, resends: true },
    orderBy: { nextAttemptAt: "asc" },
    take: SWEEP_BATCH,
  });
  for (const row of overdue) await enqueueWebhookSend(row.id, row.resends);
  return overdue.length;
}
