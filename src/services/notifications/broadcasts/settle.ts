import { logger } from "../../../lib/logger.js";
import {
  countBroadcastDeliveries,
  findBroadcast,
  finishBroadcastIfDone,
  keepBroadcastCounts,
} from "../../../repositories/notifications/broadcast.repository.js";
import { findUserById } from "../../../repositories/user/user.repository.js";
import { BROADCAST_FINISHED_EVENT } from "../events/broadcast.events.js";
import { notify } from "../notify.js";

/**
 * Finish a broadcast whose last delivery has settled, and tell the operator
 * who sent it (M81 T81.17).
 *
 * Asked after every delivery of a broadcast ends, and once by the fan-out for
 * an audience nobody in which was sent to. The finishing is one conditional
 * statement, so of the deliveries that end together one finishes it, and the
 * operator is told once: the message is keyed by the broadcast besides.
 *
 * A broadcast that does not finish here may have been cancelled or failed,
 * and its counts are then kept once nothing of it waits (review Q8);
 * `deliveryId` is the delivery that just settled, which is how a message sent
 * across a cancel is counted as what it became.
 *
 * Never throws: it runs after a delivery's own work, which is done.
 */
export async function settleBroadcast(
  broadcastId: string,
  at: Date = new Date(),
  deliveryId: string | null = null,
): Promise<boolean> {
  try {
    if (!(await finishBroadcastIfDone(broadcastId, at))) {
      await keepBroadcastCounts(broadcastId, deliveryId);
      return false;
    }
    const broadcast = await findBroadcast(broadcastId);
    if (!broadcast?.sentById) return true;
    const operator = await findUserById(broadcast.sentById);
    if (!operator?.email) return true;
    const counts = await countBroadcastDeliveries(broadcastId);
    await notify(
      BROADCAST_FINISHED_EVENT,
      {
        title: broadcast.title,
        total: String(counts.total),
        sent: String(counts.sent),
        failed: String(counts.failed),
        skipped: String(counts.skipped),
        broadcastId,
      },
      {
        // To the operator who sent it, and not to the instance's ops inbox.
        admin: operator.email,
        dedupeKey: `broadcast-finished:${broadcastId}`,
        origin: { type: "broadcast", id: broadcastId },
      },
    );
    return true;
  } catch (err) {
    logger.error({ broadcastId, err }, "could not finish a broadcast");
    return false;
  }
}
