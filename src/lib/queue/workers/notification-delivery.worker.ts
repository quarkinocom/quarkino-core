import { messageForChannel } from "../../../services/notifications/patterns/resolve.js";
import { firstReceiptCheckAt } from "../../../services/notifications/receipt-poll.service.js";
import { DelayedError, Worker, type Job } from "bullmq";
import { createRedisConnection } from "../connection.js";
import { QueueName } from "../queue-names.js";
import { settleCarriedSiblings } from "../../../services/notifications/digest/carriage.js";
import { identityForLocale } from "../../../services/notifications/channels/identity.js";
import { logger } from "../../logger.js";
import { findProvider } from "../../../services/notifications/providers/registry.js";
import { addressedTo, reachOf } from "../../../services/notifications/channels/reach.js";
import {
  ChannelSendError,
  classifyFailure,
  type ChannelFailureClass,
} from "../../../services/notifications/providers/types.js";
import {
  bumpDeliveryAttempts,
  countAttemptsAt,
  findChannelById,
  findDelivery,
  markDeliveryFailedClassified,
  markDeliverySent,
  markDeliverySkipped,
  recordAttempt,
  updateDeliveryTraversal,
} from "../../../repositories/notifications/notification.repository.js";
import type { NotificationDeliveryJobData } from "../../../services/notifications/notify.js";
import {
  channelIsAvailable,
  recordChannelFailure,
  recordChannelSuccess,
} from "../../../services/notifications/channel-health.service.js";
import {
  effectiveLimitsFor,
  getNotificationLimits,
  kindStoppedBecause,
} from "../../../services/notifications/limits.js";
import { checkUsageAlerts } from "../../../services/notifications/usage.service.js";
import { takeChannelSlot } from "../../../services/notifications/channel-rate.js";
import { settleBroadcast } from "../../../services/notifications/broadcasts/settle.js";

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Consumes one notification-delivery job (M10 T10.7, rebuilt by M41 T41.2b).
 *
 * The job now carries an ORDERED ROUTE rather than a single channel, and this
 * walks it. The rules that make the walk correct rather than merely present:
 *
 *  - **The delivery row is the logical unit.** One notification is one row
 *    however many channels it is offered to, with an attempt beneath it per try.
 *    Modelling each attempt as its own delivery would break dedupe (the key is
 *    unique on the row) and reporting (retries would be counted as sends).
 *  - **Classification decides the move.** `retry_here` hands back to BullMQ and
 *    the same channel is tried again; `retry_elsewhere` advances to the next
 *    channel; `terminal` stops. Fallback without that distinction is how one
 *    malformed number is offered to three gateways and billed three times.
 *  - **An open circuit is a skip, not a drop.** The traversal moves past the
 *    channel; only running out of channels fails the delivery (D41.4).
 *
 * `token` is the lock BullMQ hands a worker's processor. With it a job that
 * must wait (its channel is at its rate, or the vendor said when to come
 * back) is put back as DELAYED, which spends none of its attempts; without it
 * (a caller that runs one job by hand) it is thrown back, as it always was.
 */
export async function processNotificationDelivery(
  job: Job<NotificationDeliveryJobData>,
  token?: string,
): Promise<void> {
  try {
    await deliver(job, token);
  } finally {
    // A broadcast is finished by the last of its deliveries to end (M81
    // T81.17), whichever way it ended. One conditional statement, and nothing
    // for a delivery that is not a broadcast's. The delivery is named so a
    // cancelled broadcast's kept counts take in a message that went across
    // the cancel (review Q8).
    if (job.data.broadcastId) {
      await settleBroadcast(job.data.broadcastId, new Date(), job.data.deliveryId);
    }
  }
}

/**
 * Put a job back to be run at `at`, without counting an attempt. False where
 * there is no lock to do it under: the caller then throws, and BullMQ retries.
 */
async function postponed(
  job: Job<NotificationDeliveryJobData>,
  token: string | undefined,
  at: number,
): Promise<boolean> {
  if (!token || typeof job.moveToDelayed !== "function") return false;
  await job.moveToDelayed(at, token);
  return true;
}

async function deliver(job: Job<NotificationDeliveryJobData>, token?: string): Promise<void> {
  const data = job.data;

  const delivery = await findDelivery(data.deliveryId);
  if (!delivery || delivery.status === "SENT") {
    return; // already delivered or the row is gone — nothing to do
  }
  // A broadcast's delivery is sent while it is waiting and at no other time
  // (M81 T81.17): a cancel closes every waiting row in one statement, and the
  // jobs already on the queue find their row closed here.
  if (delivery.broadcastId && delivery.status !== "QUEUED") return;

  // Thrown mid-flight, the kill switch stops a metered send even after it was
  // queued. A switch that only applies to messages not yet enqueued would not
  // help the incident it exists for. So does a kind's feature switched off.
  const stopped = await kindStoppedBecause(data.channelKind);
  if (stopped) {
    await recordAttempt({
      deliveryId: delivery.id,
      routePosition: delivery.routePosition,
      attemptNumber: (await countAttemptsAt(delivery.id, delivery.routePosition)) + 1,
      channelId: null,
      channelType: delivery.channelType,
      outcome: "REFUSED",
      failureClass: "terminal",
      error: stopped.reason,
    });
    await markDeliverySkipped(delivery.id, stopped.reason);
    return;
  }

  let lastClass: ChannelFailureClass = "terminal";
  let lastError = "no channel attempted";
  /**
   * Did any step get as far as a provider?
   *
   * This is what keeps the SKIPPED/FAILED distinction the status enum already
   * documents. A route whose every channel was switched off or deleted between
   * enqueue and delivery was DELIBERATELY not sent — an operator did that — and
   * it stays SKIPPED, exactly as it was before M41. A route we tried and could
   * not deliver on is FAILED, with the attempt chain saying why. An open
   * breaker counts as trying: the provider is refusing, not absent (D41.4).
   */
  let reachedAProvider = false;
  /** The error to hand back to BullMQ once the route is exhausted. */
  let lastThrown: Error | null = null;

  for (let position = delivery.routePosition; position < data.route.length; position++) {
    const step = data.route[position]!;
    const channel = await findChannelById(step.channelId);
    if (!channel || !channel.isActive) {
      lastClass = "retry_elsewhere";
      lastError = "channel unavailable at delivery time";
      await recordAttempt({
        deliveryId: delivery.id,
        routePosition: position,
        attemptNumber: 1,
        channelId: null,
        channelType: step.channelType,
        outcome: "REFUSED",
        failureClass: lastClass,
        error: lastError,
      });
      continue;
    }

    // An open breaker is skipped, and the notification traverses (D41.4).
    if (!(await channelIsAvailable(channel.id))) {
      reachedAProvider = true;
      lastClass = "retry_elsewhere";
      lastError = "channel circuit is open";
      await recordAttempt({
        deliveryId: delivery.id,
        routePosition: position,
        attemptNumber: 1,
        channelId: channel.id,
        channelType: step.channelType,
        outcome: "REFUSED",
        failureClass: lastClass,
        error: lastError,
      });
      continue;
    }

    const provider = findProvider(step.channelType);
    if (!provider) {
      reachedAProvider = true;
      lastClass = "retry_elsewhere";
      lastError = "no provider registered for this channel type";
      await recordAttempt({
        deliveryId: delivery.id,
        routePosition: position,
        attemptNumber: 1,
        channelId: channel.id,
        channelType: step.channelType,
        outcome: "REFUSED",
        failureClass: lastClass,
        error: lastError,
      });
      continue;
    }

    // A channel that addresses a person and has nowhere to reach them is
    // passed over, not failed: none of their devices on this transport (M80,
    // #1372), or no identity at the system this chat channel speaks to (M81
    // T81.15). The next channel of the kind may reach them. With none
    // anywhere, the delivery ends as it always did for a person with no
    // device: terminal, and saying so.
    const reach = await reachOf(provider, channel.config, data.to);
    if (!reach.reached) {
      reachedAProvider = true;
      lastClass = "terminal";
      lastError = reach.reason;
      await recordAttempt({
        deliveryId: delivery.id,
        routePosition: position,
        attemptNumber: 1,
        channelId: channel.id,
        channelType: step.channelType,
        outcome: "REFUSED",
        failureClass: lastClass,
        error: lastError,
      });
      continue;
    }

    // What THIS channel sends: what was rendered for its contract, or the
    // approved pattern bound on it, by the form the event takes (M80 T80.10).
    const chosen = messageForChannel(provider, channel.id, data.rendered, data.patterns);
    const message = "message" in chosen ? addressedTo(chosen.message, reach.to) : null;
    if (!message) {
      reachedAProvider = true;
      lastClass = "retry_elsewhere";
      lastError = "refused" in chosen ? chosen.refused : "nothing to send";
      await recordAttempt({
        deliveryId: delivery.id,
        routePosition: position,
        attemptNumber: 1,
        channelId: channel.id,
        channelType: step.channelType,
        outcome: "REFUSED",
        failureClass: lastClass,
        error: lastError,
      });
      continue;
    }

    const limits = await effectiveLimitsFor(provider.limits, provider.kind);
    const attemptsHere = await countAttemptsAt(delivery.id, position);

    if (attemptsHere >= limits.maxAttempts) {
      // This channel has had its allowance. Move on rather than keep paying,
      // and before a slot is taken: a channel moved past spends none.
      lastClass = "retry_elsewhere";
      lastError = `attempt cap (${limits.maxAttempts}) reached on this channel`;
      continue;
    }

    // The rate cap QUEUES rather than drops (T41.1g AC2): the job is thrown
    // back to BullMQ, which retries it with the queue's own backoff. A cap that
    // discarded messages would trade a cost problem for a lost-message problem.
    //
    // A slot is TAKEN, in one step, before the send (#1451). Counting the
    // window and sending while the count was under the rate let the ten jobs
    // this worker runs at once read one count and all send.
    if (!(await takeChannelSlot(channel.id, limits))) {
      await updateDeliveryTraversal(delivery.id, { routePosition: position });
      // Waiting is not failing (M81 T81.17). Thrown back, each wait spent one
      // of the job's three attempts, and a message that met a full window
      // three times was left QUEUED with no job. Put back as delayed it
      // spends none (docs.bullmq.io/patterns/process-step-jobs), for between
      // half a window and a window and a half, so the jobs that met the cap
      // together do not all come back in the same instant.
      const wait = limits.windowSeconds * 1000 * (0.5 + Math.random());
      if (await postponed(job, token, Date.now() + wait)) throw new DelayedError();
      throw new Error(`channel ${channel.name} is at its window rate — requeued`);
    }

    reachedAProvider = true;
    await updateDeliveryTraversal(delivery.id, {
      routePosition: position,
      channelId: channel.id,
      channelType: step.channelType,
    });

    try {
      // M51 T51.6a (#350 AC1): the sender identity for THIS recipient's
      // language, applied to the config the provider parses. A locale with no
      // override gets the channel's own values back unchanged, so a missing
      // identity is never a failed send (AC2).
      const cost = await provider.send(
        identityForLocale(channel.type, channel.config, data.locale),
        message,
      );
      await recordAttempt({
        deliveryId: delivery.id,
        routePosition: position,
        attemptNumber: attemptsHere + 1,
        channelId: channel.id,
        channelType: step.channelType,
        outcome: "OK",
        // Acceptance is not delivery. A provider that reports back leaves this
        // PENDING until its callback lands (#342 AC1); one that does not says
        // so, and `not_supported` is terminal rather than a message waiting
        // forever for a receipt nobody is going to send (#342 AC6).
        //
        // A provider that reports only when asked is pending too, and is given
        // the time of the first question (M80 T80.17). Without an id from the
        // gateway there is nothing to ask about, and it says so.
        ...(provider.receipts === "poll" && cost?.providerMessageId
          ? {
              receiptState: "pending",
              providerMessageId: cost.providerMessageId,
              receiptNextCheckAt: firstReceiptCheckAt(),
            }
          : { receiptState: provider.receipts === "webhook" ? "pending" : "not_supported" }),
        ...(cost
          ? {
              units: cost.units,
              unitKind: cost.unitKind,
              costMinor: cost.costMinor,
              currencyCode: cost.currencyCode,
            }
          : {}),
      });
      await recordChannelSuccess(channel.id);
      await markDeliverySent(delivery.id);
      // A digest's passengers resolve with the message that carried them
      // (M51 T51.5b, #346 AC8). A no-op for every ordinary delivery.
      await settleCarriedSiblings(delivery.id, { sent: true });
      await checkUsageAlerts();
      return;
    } catch (err) {
      lastClass = classifyFailure(provider, err);
      lastError = errorMessage(err);
      await recordAttempt({
        deliveryId: delivery.id,
        routePosition: position,
        attemptNumber: attemptsHere + 1,
        channelId: channel.id,
        channelType: step.channelType,
        outcome: "FAILED",
        failureClass: lastClass,
        error: lastError,
      });
      // The delivery's own `attempts` counter still counts tries, as it did
      // before M41. The attempt ROWS are the detail; this column is the number
      // every existing read of a delivery already shows.
      await bumpDeliveryAttempts(delivery.id);
      await recordChannelFailure(channel.id, channel.name, lastClass, lastError);
      await checkUsageAlerts();

      if (lastClass === "terminal") {
        // A rejected recipient is rejected everywhere. Offering it to the next
        // gateway buys nothing and costs a message.
        await markDeliveryFailedClassified(delivery.id, lastError, lastClass);
        await settleCarriedSiblings(delivery.id, {
          sent: false,
          error: lastError,
          failureClass: lastClass,
        });
        return;
      }
      if (lastClass === "retry_here") {
        const maxAttempts = job.opts.attempts ?? 1;
        const isFinalJobAttempt = job.attemptsMade + 1 >= maxAttempts;
        // A vendor that said when to come back is obeyed (HTTP 429's
        // `Retry-After`, a bot API's `retry_after`): the job waits that long
        // and spends no attempt of its own. The attempt ROWS still count, so
        // the channel's cap ends a vendor that says "wait" for ever.
        const retryAfterMs = err instanceof ChannelSendError ? err.retryAfterMs : undefined;
        if (
          retryAfterMs !== undefined &&
          attemptsHere + 1 < limits.maxAttempts &&
          (await postponed(job, token, Date.now() + retryAfterMs))
        ) {
          throw new DelayedError();
        }
        if (attemptsHere + 1 < limits.maxAttempts && !isFinalJobAttempt) {
          throw err instanceof ChannelSendError ? err : new Error(lastError);
        }
        // Out of retries here; the next channel is the remaining option.
      }
      // retry_elsewhere, or a here-retry that is spent: fall through and
      // advance to the next step of the route.
      lastThrown = err instanceof Error ? err : new Error(lastError);
    }
  }

  // Every route exhausted.
  if (!reachedAProvider) {
    // Nothing was configured to carry this: every step was absent or switched
    // off. That is a deliberate non-send, not a delivery failure, and it is the
    // pre-M41 behaviour preserved.
    await markDeliverySkipped(delivery.id, lastError);
    return;
  }
  // The delivery is terminal, carrying the LAST classification, and it surfaces
  // on the ops dashboard — never swallowed, and never retried forever against a
  // provider that is refusing (D41.4).
  await markDeliveryFailedClassified(delivery.id, lastError, lastClass);
  await settleCarriedSiblings(delivery.id, {
    sent: false,
    error: lastError,
    failureClass: lastClass,
  });
  // Handed back to BullMQ so the job is retained as a dead-letter and the
  // failure is logged, exactly as an exhausted single-channel delivery was
  // before M41. Nothing here re-sends: the delivery row is already terminal and
  // the guard at the top of this function stops a redelivery from trying again.
  if (lastThrown !== null) throw lastThrown;
}

export function startNotificationDeliveryWorker(): Worker<NotificationDeliveryJobData> {
  const worker = new Worker<NotificationDeliveryJobData>(
    QueueName.NotificationDelivery,
    processNotificationDelivery,
    { connection: createRedisConnection(), concurrency: 10 },
  );

  worker.on("completed", (job) => {
    logger.info({ jobId: job.id, deliveryId: job.data.deliveryId }, "notification delivered");
  });
  worker.on("failed", (job, err) => {
    logger.error(
      {
        jobId: job?.id,
        deliveryId: job?.data.deliveryId,
        attemptsMade: job?.attemptsMade,
        // A vendor quotes the address it refused.
        error: job ? err.message.replaceAll(job.data.to, "[recipient]") : err.message,
      },
      "notification delivery failed",
    );
  });

  return worker;
}

/** Re-exported so the ops surfaces can read the same limits the worker enforces. */
export { getNotificationLimits };
