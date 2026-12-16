import { spendByCurrencyBetween } from "../../repositories/notifications/notification.repository.js";
import { convertSpend } from "../currency/spend-conversion.js";
import type { ConvertedSpend } from "../../lib/money/spend.js";

/**
 * The ONE place the notification spend alert's figure is computed
 * (M68 T68.3, #686 AC 4 and AC 6).
 *
 * ## Why a wrapper this thin is worth a file
 *
 * #349 AC 6 asks that the cost report and the monthly alert agree about what a
 * period cost, and #686 AC 4 asks it again of the corrected figure. Both
 * already read the same grouped query and the same converter — which is the
 * strong form of agreement, and it is still not quite one place: the alert and
 * the report each assembled the pair themselves, so one of them could have been
 * changed to group differently, or to convert at a different instant, and
 * nothing would have said so.
 *
 * 🔴 AND NO TEST COULD HAVE SAID SO EITHER. Measured, not assumed: the report's
 * basis was replaced with a SECOND call to the same converter — a duplicate
 * implementation, arithmetically correct that day — and the whole suite stayed
 * green, including the case that runs the alarm for real and compares its
 * payload with the report's. A test comparing two numbers cannot see a second
 * implementation that agrees today; it only sees the day it stops agreeing,
 * which is a day too late for a control the uncapped-spend policy rests on.
 *
 * So the protection is structural rather than behavioural: there is one call
 * site, and a second implementation has to be written deliberately rather than
 * arrived at by editing one caller. `spend-basis.test.ts` holds that.
 *
 * ## What the two callers differ in, legitimately
 *
 * Only the bounds and the instant. The alert asks "since the first of the
 * month, converted at now"; the report asks about a closed period, converted at
 * `min(window.to, now)` so a period that has ended is never restated at today's
 * rate. Those are the arguments — everything else is shared.
 */
export async function notificationSpendBasis(input: {
  since: Date;
  /** Omitted by the alert, which asks up to now. */
  until?: Date;
  /** The instant the rates are read at. One per call, never per attempt (D68.5). */
  at: Date;
  /** The instance's spend currency — what the threshold is denominated in. */
  usageCurrency: string;
}): Promise<ConvertedSpend> {
  return convertSpend(
    await spendByCurrencyBetween(input.since, input.until),
    input.usageCurrency,
    input.at,
  );
}
