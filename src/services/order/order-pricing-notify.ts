import { notify } from "../notifications/notify.js";
import { formatPlainAmount } from "../currency/format-amount.js";
import { isDiscretionaryDiscountAlertEnabled } from "../settings/notification-settings.js";
import { logger } from "../../lib/logger.js";

/**
 * Ops alert when an operator sets a price nobody published (M39 T39.3c).
 *
 * The owner's decision (D39.1) removed the ceiling, so the controls that remain
 * are the capability, the mandatory reason, the audit row — and somebody
 * finding out. This is the last one, and it is strictly opt-in for the same
 * reason its neighbours are: a shop that negotiates routinely does not want an
 * email per sale, and an alert everybody filters looks like a control while
 * being none.
 *
 * Fire-and-forget: `notify` must never throw into a pricing path. An operator
 * mid-negotiation should not see an order fail because an SMTP host was slow.
 *
 * The payload names WHO gave away WHAT and WHY, and does not name the customer.
 * Who discounted how much is an ops question, and the ops inbox has a wider
 * readership than the order does.
 */
export async function notifyDiscretionaryDiscount(input: {
  orderNumber: string;
  /** `discount` for an order-level adjustment, `price override` for a line. */
  instrument: "discount" | "price override";
  amountCents: number;
  currency: string;
  reason: string;
  actor: string;
  at?: Date;
}): Promise<void> {
  try {
    if (!(await isDiscretionaryDiscountAlertEnabled())) return;
    const at = input.at ?? new Date();
    await notify(
      "commerce.order.discretionary_discount",
      {
        orderNumber: input.orderNumber,
        instrument: input.instrument,
        amount: `${await formatPlainAmount(input.amountCents, input.currency)} ${input.currency}`,
        reason: input.reason,
        actor: input.actor,
      },
      // Per order, per instrument, per minute: an operator adjusting a figure
      // three times while the client thinks about it sends one notice, not three.
      {
        dedupeKey: `discretionary:${input.orderNumber}:${input.instrument}:${at
          .toISOString()
          .slice(0, 16)}`,
      },
    );
  } catch (err) {
    logger.error({ err }, "discretionary-discount alert failed");
  }
}
