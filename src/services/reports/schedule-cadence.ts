import { civilDate, gregorianCivilDate, zonedTimeToUtc } from "./period.js";
import type { CivilDate, PeriodOptions } from "./period.js";

/**
 * When a schedule next fires (M43 T43.3c).
 *
 * ## The clock is the SHOP's, not UTC
 *
 * #534 settled that a report's day boundary follows `reports_timezone`, and a
 * schedule has to agree with the report it delivers. An operator asking for the
 * sales figures "at seven" means seven where the shop is, and a schedule firing
 * at 07:00 UTC would deliver a window bounded in Rome at a time chosen in
 * Greenwich — off by an hour for half the year and by two for the other half,
 * which is exactly the kind of drift nobody attributes to the right cause.
 *
 * So the wall-clock time is resolved through `zonedTimeToUtc`, which already
 * does the two-pass offset lookup that makes a time adjacent to a DST
 * transition come out right.
 *
 * ## The month is the SCHEDULE'S month (T62.2, #405)
 *
 * "The 1st of the month" is a user-facing promise, and on an instance whose
 * reports are cut in the Persian calendar it must mean the month the operator
 * sees on the report this firing delivers — Farvardin 1, not 1 March. So
 * MONTHLY reads the civil day in the calendar the caller resolved (the
 * schedule's own override where it has one, the instance's report calendar
 * otherwise — the same chain the report run resolves, so the firing and the
 * delivered labels cannot disagree). DAILY and WEEKLY need no calendar: both
 * calendars begin days at local midnight and share the seven-day week, so
 * their boundaries are identical in either. The probe WALK below stays
 * Gregorian throughout — it is `Date.UTC` stepping, a mechanism, not a label.
 *
 * ## Why this is arithmetic and not a cron expression
 *
 * A cron string is a second scheduling vocabulary an operator would have to
 * learn and this system would have to validate, and the three cadences a report
 * is actually wanted on — daily, weekly, monthly — are the three below. The
 * database refuses a row whose day column disagrees with its cadence, so the
 * cases here are total rather than defensive.
 */

/**
 * The three cadences, as a value type rather than as one feature's enum.
 *
 * `ReportScheduleCadence` and `ExportScheduleCadence` are separate Postgres
 * types on purpose — widening one feature's vocabulary must not silently widen
 * the other's — and both are assignable to this. What is shared is the
 * ARITHMETIC below, because two implementations of "when does a weekly thing
 * next happen" is how two features come to disagree about a Sunday.
 */
export type ScheduleCadence = "DAILY" | "WEEKLY" | "MONTHLY";

/** Everything about a schedule that decides when it fires. */
export interface CadenceSpec {
  cadence: ScheduleCadence;
  /** Minutes past midnight in the reporting timezone. */
  sendAtMinute: number;
  /** 0 (Sunday) to 6, for WEEKLY. */
  dayOfWeek: number | null;
  /** 1 to 28, for MONTHLY. */
  dayOfMonth: number | null;
}

const MS_PER_DAY = 86_400_000;

/** The wall-clock time this schedule fires at, as `zonedTimeToUtc` takes it. */
function timeOfDay(spec: CadenceSpec) {
  return {
    hour: Math.floor(spec.sendAtMinute / 60),
    minute: spec.sendAtMinute % 60,
    second: 0,
    ms: 0,
  };
}

/**
 * The first firing STRICTLY after `after`.
 *
 * Strictly, and it matters: the value is written back onto the row when a run
 * finishes, so an inclusive answer would re-arm the schedule for the instant it
 * has just delivered and the sweep would fire it again for ever.
 *
 * The search walks forward a day at a time from the civil date `after` falls
 * on. A whole year is far more than any of the three cadences needs — a monthly
 * schedule is at most 31 days out in either calendar — and the bound exists so
 * a zone or a calendar this code has not met cannot turn a wrong answer into a
 * loop.
 */
export function nextRunAfter(spec: CadenceSpec, after: Date, period: PeriodOptions): Date {
  const { timeZone } = period;
  const start = gregorianCivilDate(after, timeZone);
  for (let offset = 0; offset <= 366; offset += 1) {
    // Stepped in UTC and re-read in the zone, so a day is never skipped or
    // repeated across a DST change: adding 24h to an instant and asking the
    // zone what date that is always advances by exactly one civil day here,
    // because midday is far from either transition. Gregorian on purpose: this
    // civil date is fed back to `Date.UTC` and `zonedTimeToUtc`, both
    // Gregorian-native (T62.2 disposition: keep-Gregorian, mechanism).
    const probe = new Date(
      Date.UTC(start.year, start.month - 1, start.day, 12) + offset * MS_PER_DAY,
    );
    const gregorian = gregorianCivilDate(probe, timeZone);
    // The day-of-month check reads the SCHEDULE's calendar; one formatter call
    // is saved where the two calendars are the same object of enquiry.
    const civil = period.calendar === "gregory" ? gregorian : civilDate(probe, period);
    if (!fires(spec, gregorian, civil)) continue;
    const at = zonedTimeToUtc(gregorian, timeOfDay(spec), timeZone);
    if (at.getTime() > after.getTime()) return at;
  }
  // Unreachable for the three cadences: a daily schedule matches every day and
  // the other two match within 31. Throwing rather than returning a plausible
  // date, because a schedule with a nonsense firing time is a schedule that
  // silently never arrives.
  throw new Error(`No firing found within a year for cadence ${spec.cadence}`);
}

/**
 * Does this schedule fire on this civil day?
 *
 * Two civil views of ONE day: `gregorian` for the weekday (the computation is
 * `Date.UTC`-based and Gregorian-native; the ANSWER is calendar-invariant),
 * `civil` in the schedule's calendar for the day-of-month — the half a person
 * was promised in their own months.
 */
function fires(spec: CadenceSpec, gregorian: CivilDate, civil: CivilDate): boolean {
  switch (spec.cadence) {
    case "DAILY":
      return true;
    case "WEEKLY":
      // The weekday of the civil date IN THE ZONE, not of the instant: a
      // schedule for Monday must be Monday where the shop is.
      return weekdayOf(gregorian) === spec.dayOfWeek;
    case "MONTHLY":
      return civil.day === spec.dayOfMonth;
    default: {
      // A cadence nobody has written a rule for must not silently never fire.
      throw new Error(`Unhandled report schedule cadence: ${String(spec.cadence)}`);
    }
  }
}

/** 0 (Sunday) to 6, from a civil date, with no timezone in the answer. */
function weekdayOf(civil: CivilDate): number {
  return new Date(Date.UTC(civil.year, civil.month - 1, civil.day)).getUTCDay();
}

/**
 * The window a firing reports over: the `rangeDays` days ENDING YESTERDAY.
 *
 * Ending yesterday rather than today, and this is the decision in the function.
 * A report delivered at 07:00 that included today would carry seven hours of a
 * day still in progress — so Monday's figures would differ from the same report
 * opened on Tuesday, and the first person to notice would be whoever tried to
 * reconcile two copies of it. A scheduled report is read as a statement about a
 * period that has CLOSED, and a closed period is also the one the cache can
 * hold for ever (T43.1c).
 */
export function scheduledWindow(
  at: Date,
  rangeDays: number,
  timeZone: string,
): { from: string; to: string } {
  // Day-count arithmetic ending yesterday; `from`/`to` are Gregorian ISO by
  // `windowBounds`' own contract (T62.2 disposition: keep-Gregorian,
  // mechanism). The report run cuts its PERIODS in the schedule's calendar.
  const today = gregorianCivilDate(at, timeZone);
  const endUtc = Date.UTC(today.year, today.month - 1, today.day) - MS_PER_DAY;
  const startUtc = endUtc - (rangeDays - 1) * MS_PER_DAY;
  return { from: isoDay(startUtc), to: isoDay(endUtc) };
}

function isoDay(utcMs: number): string {
  return new Date(utcMs).toISOString().slice(0, 10);
}
