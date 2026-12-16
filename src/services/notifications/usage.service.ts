import { logger } from "../../lib/logger.js";
import { countAttemptsSince } from "../../repositories/notifications/notification.repository.js";
import { describeUnconvertible } from "../../lib/money/spend.js";
import { notificationSpendBasis } from "./spend-basis.js";
import { getNotificationLimits, type NotificationLimits } from "./limits.js";
import { notify } from "./notify.js";

/**
 * The two alerts that stand in for a spend ceiling (M41 T41.1g, inheriting M45
 * D45.4 unchanged).
 *
 * There is deliberately no hard ceiling — the owner chose usage accounting and
 * alerting, with the runaway-loop risk put to them in writing. What is left is
 * the kill switch, the per-channel rate limits, and these two alerts, and the
 * second is not a variant of the first:
 *
 *  - **The monthly threshold** answers "are we spending more than we meant to",
 *    and it notices a runaway loop only after it has finished being expensive.
 *  - **The rate anomaly** answers "is something running away right now", in a
 *    window measured in minutes. It is the one that catches the loop while it
 *    is still happening, which with no ceiling is the only thing that does.
 *
 * The ledger these read is `notification_attempts` — the row that recorded the
 * send is the row that knows what it cost. A separate cost table would be a
 * second answer to the same question.
 *
 * ## The spend figure is MONEY, and it was not always (M68 T68.3, #686)
 *
 * The monthly threshold used to compare a naive sum of minor units across every
 * currency in the ledger against a threshold of the same kind — a quantity that
 * is not money in any currency. It is converted now, through `convertSpend`,
 * which is also what #349's cost report publishes as its `alertBasisMinor`: the
 * two agree because both are right, rather than because one was bent to match
 * the other.
 */

/** The first instant of the current calendar month, UTC. */
export function startOfMonth(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/**
 * Check both alert conditions.
 *
 * Best-effort and deduped per period, so a busy hour turns one warning into one
 * warning. Both go through the notification engine rather than a bespoke path —
 * an ops signal nobody configured a channel for is not an ops signal.
 */
export async function checkUsageAlerts(
  limits?: NotificationLimits,
  now: Date = new Date(),
): Promise<void> {
  try {
    const resolved = limits ?? (await getNotificationLimits());

    if (resolved.spendAlertMinor > 0) {
      // 🔴 CONVERTED, not summed (M68 T68.3, #686). The threshold is a number of
      // minor units OF THE INSTANCE'S SPEND CURRENCY, so the figure compared
      // against it has to be one too. It used to be a naive sum across every
      // currency in the ledger — a €1 charge and a $1 charge adding to 200,
      // which is not money in either.
      // Through `notificationSpendBasis`, which #349's cost report also calls —
      // ONE call site, so the alarm and the dashboard cannot be given different
      // bounds or different instants by an edit to either one.
      const spend = await notificationSpendBasis({
        since: startOfMonth(now),
        at: now,
        usageCurrency: resolved.usageCurrency,
      });
      if (spend.convertedMinor >= resolved.spendAlertMinor) {
        await notify(
          "notification.spend_threshold",
          {
            spentMinor: String(spend.convertedMinor),
            thresholdMinor: String(resolved.spendAlertMinor),
            currency: resolved.usageCurrency,
            // Spend that could not be expressed in the instance's currency is
            // NAMED rather than dropped (#686 AC 2). A total that quietly
            // excludes rows is the same defect one step over, and the operator
            // reading this is the only person who can go and add the rate.
            unconvertible: describeUnconvertible(spend.unconvertible),
          },
          // Once per calendar month. A threshold does not un-cross itself.
          { dedupeKey: `notification-spend:${now.getUTCFullYear()}-${now.getUTCMonth()}` },
        );
      }
    }

    const windowStart = new Date(now.getTime() - resolved.rateAlertWindowMinutes * 60_000);
    const sends = await countAttemptsSince(windowStart);
    if (sends >= resolved.rateAlertSends) {
      await notify(
        "notification.rate_anomaly",
        {
          sends: String(sends),
          windowMinutes: String(resolved.rateAlertWindowMinutes),
          threshold: String(resolved.rateAlertSends),
        },
        // Per window, not per send: the point is to be told once that something
        // is running away, not to be told by the thing that is running away.
        {
          dedupeKey: `notification-rate:${Math.floor(
            now.getTime() / (resolved.rateAlertWindowMinutes * 60_000),
          )}`,
        },
      );
    }
  } catch (err) {
    logger.error({ err }, "notification usage alerting failed");
  }
}
