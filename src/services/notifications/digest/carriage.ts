import {
  countAttemptsAt,
  findDelivery,
  markDeliveryFailedClassified,
  markDeliverySent,
  recordAttempt,
} from "../../../repositories/notifications/notification.repository.js";
import { carriedSiblingsOf } from "../../../repositories/notifications/digest.repository.js";

/**
 * Recording what a digest carried (M51 T51.5b, #346 AC8).
 *
 * The events inside a window keep their own delivery rows, and one provider
 * call carries all of them. So when the CARRIER resolves, its passengers resolve
 * with it — each against its own attempt row, saying which message carried it.
 *
 * ## One provider call, one billable attempt
 *
 * The passengers' attempts deliberately carry no `units`, `costMinor` or
 * channel id. There was one call to one provider and it is on the carrier's
 * attempt; costing the passengers as well would make #349's report say a digest
 * of five cost five times what the provider charged for it, and a report that
 * disagrees with the invoice is worse than no report.
 *
 * A no-op for every ordinary delivery: `carriedSiblingsOf` finds nothing unless
 * this delivery is a window's carrier.
 */
export async function settleCarriedSiblings(
  carrierDeliveryId: string,
  outcome: { sent: true } | { sent: false; error: string; failureClass: string },
): Promise<number> {
  const siblings = await carriedSiblingsOf(carrierDeliveryId);
  for (const sibling of siblings) {
    const delivery = await findDelivery(sibling.deliveryId);
    if (!delivery || delivery.status === "SENT") continue;
    await recordAttempt({
      deliveryId: sibling.deliveryId,
      routePosition: delivery.routePosition,
      attemptNumber: (await countAttemptsAt(sibling.deliveryId, delivery.routePosition)) + 1,
      channelId: null,
      channelType: delivery.channelType,
      outcome: outcome.sent ? "OK" : "FAILED",
      failureClass: outcome.sent ? null : outcome.failureClass,
      error: outcome.sent ? null : outcome.error,
      // Nothing is waiting for a receipt about a message that was carried: the
      // provider knows one message, and its receipt lands on the carrier.
      receiptState: "not_supported",
    });
    if (outcome.sent) await markDeliverySent(sibling.deliveryId);
    else
      await markDeliveryFailedClassified(sibling.deliveryId, outcome.error, outcome.failureClass);
  }
  return siblings.length;
}
