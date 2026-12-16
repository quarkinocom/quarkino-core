import type { Job } from "bullmq";
import { prisma } from "../../database/prisma.js";
import { logger } from "../../lib/logger.js";
import { notificationDeliveryQueue } from "../../lib/queue/queues.js";
import { processNotificationDelivery } from "../../lib/queue/workers/notification-delivery.worker.js";
import type { RenderContext } from "./render/index.js";
import { deliveryJobIdFor, notify, type NotificationDeliveryJobData } from "./notify.js";

/**
 * `notify()`, then the delivery its jobs would get from the worker, here and
 * now (M74 T74.8). For a sender that cannot count on a worker: the upgrade
 * command, whose failure notice matters most exactly when the worker is not
 * running, since the worker waits for a successful upgrade before it starts.
 *
 * The jobs are enqueued as always and delivered through the worker's own
 * processor, so what reaches ops is what the worker would have sent. A
 * delivery that went out leaves its job behind for nobody: it is removed. One
 * that has to be tried again stays queued for the worker, which will skip it
 * if it is sent by then.
 */

export type DeliveryOutcome = "delivered" | "queued" | "skipped" | "failed";

export async function notifyNow(
  eventKey: string,
  context: RenderContext,
  origin: { type: string; id: string },
): Promise<DeliveryOutcome> {
  try {
    await notify(eventKey, context, { dedupeKey: `${origin.type}:${origin.id}`, origin });
    const deliveries = await prisma.notificationDelivery.findMany({
      where: { eventKey, originType: origin.type, originId: origin.id },
      select: { id: true, dedupeKey: true },
    });
    if (deliveries.length === 0) return skipped(eventKey);
    for (const delivery of deliveries) {
      if (!delivery.dedupeKey) continue;
      // The queue is untyped; what `notify()` put on it is a delivery's job.
      const job = (await notificationDeliveryQueue.getJob(deliveryJobIdFor(delivery.dedupeKey))) as
        Job<NotificationDeliveryJobData> | undefined;
      if (!job) continue;
      try {
        await processNotificationDelivery(job);
      } catch (error) {
        // Handed back for another try: the worker will make it.
        logger.warn({ eventKey, err: error }, "notification left queued for the worker");
      }
    }
    const after = await prisma.notificationDelivery.findMany({
      where: { id: { in: deliveries.map((delivery) => delivery.id) } },
      select: { status: true, dedupeKey: true, error: true },
    });
    if (after.every((delivery) => delivery.status === "SENT" || delivery.status === "SKIPPED")) {
      for (const delivery of after) {
        if (!delivery.dedupeKey) continue;
        const job = await notificationDeliveryQueue.getJob(deliveryJobIdFor(delivery.dedupeKey));
        await job?.remove().catch(() => {});
      }
      return after.some((delivery) => delivery.status === "SENT")
        ? "delivered"
        : skipped(
            eventKey,
            after.map((delivery) => delivery.error),
          );
    }
    return after.some((delivery) => delivery.status === "QUEUED") ? "queued" : "failed";
  } catch (error) {
    logger.error({ eventKey, err: error }, "notification failed");
    return "failed";
  }
}

/**
 * Nobody to tell, said once. With no delivery at all, there was no ops inbox or
 * the event is off. A delivery skipped says why itself (no channel takes it,
 * most often: no mail relay), and that reason is the one given, since the
 * inbox is set.
 */
function skipped(eventKey: string, reasons: readonly (string | null)[] = []): DeliveryOutcome {
  const why = [...new Set(reasons.filter((reason): reason is string => Boolean(reason)))];
  logger.info(
    { eventKey },
    why.length > 0
      ? `notification skipped: ${why.join("; ")}`
      : "notification skipped: no ops recipient is configured, or the event is off",
  );
  return "skipped";
}
