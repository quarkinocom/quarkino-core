import type { MembershipTermUnit } from "../../generated/prisma/enums.js";

/**
 * Add a plan's term to a date (M48 T48.1b).
 *
 * Calendar arithmetic, not a multiple of 86 400 000. A plan sold as "one
 * month" starting on 31 January must end on 28 February, and a plan sold as
 * "one year" over a leap year must still end on the same date — adding 30 or
 * 365 days gets both wrong, and gets them wrong in the customer's disfavour
 * roughly half the time.
 *
 * ## Why the end-of-month clamp is explicit
 *
 * `Date` rolls over rather than clamping: 31 January plus one month is 31
 * February, which it silently reads as 3 March. A customer who bought a
 * monthly membership on the 31st would get three extra days in short months
 * and, on renewal, drift further every cycle. So the day is clamped to the
 * last day of the target month, which is what every billing system that has
 * met this problem does.
 *
 * UTC throughout, matching the rest of this codebase's date handling: a term
 * boundary that moved with the server's timezone would expire memberships an
 * hour early twice a year.
 */
export function addTerm(from: Date, unit: MembershipTermUnit, count: number): Date {
  const result = new Date(from.getTime());
  switch (unit) {
    case "DAY":
      result.setUTCDate(result.getUTCDate() + count);
      return result;
    case "WEEK":
      result.setUTCDate(result.getUTCDate() + count * 7);
      return result;
    case "MONTH":
      return addMonths(result, count);
    case "YEAR":
      return addMonths(result, count * 12);
  }
}

/** Months added with the day clamped to the target month's length. */
function addMonths(from: Date, months: number): Date {
  const day = from.getUTCDate();
  const result = new Date(from.getTime());
  // Set to the 1st BEFORE moving the month, so the rollover cannot happen
  // while we are still deciding which month we are in.
  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() + months);
  const lastDay = new Date(
    Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0),
  ).getUTCDate();
  result.setUTCDate(Math.min(day, lastDay));
  return result;
}

/**
 * Where a renewal's new term STARTS (M48 D48.3, T48.2c AC6-AC9).
 *
 * From the ORIGINAL end date, not from the day of the renewal. Not doing this
 * is precisely what turns grace into a free extension: a member who renews on
 * day 10 of a 30-day grace would otherwise gain 30 days they did not pay for,
 * and the incentive would be to always renew late.
 *
 * Extending from the original end means the paid period is CONTINUOUS and a
 * late renewal buys the same amount of time an early one does — which is also
 * the only version a customer can be told in one sentence.
 *
 * ## The one exception, and why it is not a loophole
 *
 * A lapse long enough that the original end is far in the past. Extending from
 * it would sell somebody a period that is already over — they would pay for a
 * month and receive a fortnight, or nothing at all. Beyond a configurable
 * threshold the membership is therefore treated as NEW and runs from the
 * renewal date.
 *
 * The threshold is a decision with a revenue consequence in both directions, so
 * it is configuration rather than a literal, and the boundary is asserted on
 * BOTH sides — an off-by-one here is a customer paying for time they cannot
 * use.
 */
export const LAPSE_THRESHOLD_SETTING_KEY = "membership_lapse_threshold_days";

/**
 * The default: 30 days past the original end.
 *
 * Comfortably longer than any grace period an instance is likely to configure,
 * so an ordinary late renewal inside grace always extends continuously, and
 * only a genuine lapse restarts.
 */
export const DEFAULT_LAPSE_THRESHOLD_DAYS = 30;

export interface RenewalWindow {
  /** Where the renewed term starts. */
  startsAt: Date;
  /**
   * True when the lapse was long enough that this is a NEW membership rather
   * than a continuation. Reported rather than inferred, because the customer is
   * told a different thing in each case.
   */
  restarted: boolean;
}

export function renewalStart(
  originalEnd: Date,
  at: Date,
  thresholdDays: number = DEFAULT_LAPSE_THRESHOLD_DAYS,
): RenewalWindow {
  // Renewing BEFORE the end — the ordinary early renewal — always continues
  // from the end. `at` is irrelevant here, which is the point: an early
  // renewal must not shorten the period either.
  if (at <= originalEnd) return { startsAt: originalEnd, restarted: false };

  const lapsedMs = at.getTime() - originalEnd.getTime();
  const thresholdMs = thresholdDays * 86_400_000;
  // `<=`, so a renewal exactly ON the threshold still CONTINUES. The boundary
  // has to fall somewhere and this is the direction that favours the customer:
  // they get the days they are paying for either way, and continuing keeps
  // their membership unbroken.
  if (lapsedMs <= thresholdMs) return { startsAt: originalEnd, restarted: false };

  return { startsAt: at, restarted: true };
}
