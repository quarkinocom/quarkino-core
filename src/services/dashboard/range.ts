import { civilDayKey, gregorianCivilDate, zonedTimeToUtc } from "../reports/period.js";
import type { Change, DashboardRange } from "./widgets/types.js";

/**
 * Range resolution + day-bucketing for time-series widgets (M19, zoned in #536).
 *
 * A day is the SHOP's day. It used to be UTC — documented and deterministic,
 * and wrong for every instance not in it: for a Rome shop "today" began at
 * 01:00 local, and the last hour of each day landed in the next bucket. #534
 * moved the reports to `reports_timezone`; a dashboard still in UTC meant two
 * surfaces showing the same business different days, which is worse than either
 * being wrong consistently.
 *
 * The zone comes from the same setting the reports read, and the arithmetic
 * comes from `reports/period.ts` — which is already zone-aware, memoises its
 * formatters and is covered by unit tests including two DST transitions. A
 * second implementation of "what day is it there" is how the two surfaces
 * disagreed in the first place.
 *
 * The **calendar** is deliberately not followed (T62.2 disposition:
 * keep-Gregorian, mechanism). For a DAY series a Persian and a Gregorian day
 * share their boundary — both begin at local midnight — so the calendar would
 * change only the LABEL, and these labels are machine-readable series keys.
 * Rendering an axis in Jalali is the panel's job, not a change to the
 * contract. Every civil read below is therefore `gregorianCivilDate`, whose
 * doc comment carries the argument; the widgets whose GROUPING genuinely
 * follows the instance calendar (the monthly tax summary) resolve
 * `PeriodOptions` through the report machinery instead.
 */

export const ALLOWED_RANGE_DAYS = [7, 30, 90] as const;
export const DEFAULT_RANGE_DAYS = 30;

const MS_PER_DAY = 86_400_000;

/** The instant the given day begins, in `timeZone`. */
export function startOfZonedDay(at: Date, timeZone: string): Date {
  const civil = gregorianCivilDate(at, timeZone);
  return zonedTimeToUtc(civil, { hour: 0, minute: 0, second: 0, ms: 0 }, timeZone);
}

/**
 * The `YYYY-MM-DD` bucket key for an instant, in `timeZone` — `civilDayKey`
 * under the dashboard's older name. It predates that helper; keeping a second
 * implementation of "what day is it there" is how the two surfaces disagreed
 * once already (#536), so this delegates rather than duplicates.
 */
export function zonedDayKey(at: Date, timeZone: string): string {
  return civilDayKey(at, timeZone);
}

/**
 * Resolve a requested day-count into a bounded window ending "now": `since` is
 * the start of the first of `days` buckets in the shop's zone, `until` is now.
 * An unknown/out-of-range value clamps to `DEFAULT_RANGE_DAYS`.
 */
export function resolveRange(
  daysInput: number | undefined,
  now: Date,
  timeZone: string,
): DashboardRange {
  const days = ALLOWED_RANGE_DAYS.includes(daysInput as (typeof ALLOWED_RANGE_DAYS)[number])
    ? (daysInput as number)
    : DEFAULT_RANGE_DAYS;
  // Walk back whole CALENDAR days rather than subtracting milliseconds: a DST
  // transition makes a local day 23 or 25 hours long, and fixed arithmetic
  // would slide the window's start an hour into the day before or after.
  const today = gregorianCivilDate(now, timeZone);
  const first = new Date(
    Date.UTC(today.year, today.month - 1, today.day) - (days - 1) * MS_PER_DAY,
  );
  const since = zonedTimeToUtc(
    { year: first.getUTCFullYear(), month: first.getUTCMonth() + 1, day: first.getUTCDate() },
    { hour: 0, minute: 0, second: 0, ms: 0 },
    timeZone,
  );
  return { days, since, until: now, timeZone };
}

/** Worked out here, so two panels cannot disagree about the zero case. */
export function changeFrom(current: number, previous: number): Change {
  const delta = current - previous;
  return {
    delta,
    percent: previous === 0 ? null : Math.round((delta / previous) * 10000) / 100,
    direction: delta > 0 ? "up" : delta < 0 ? "down" : "flat",
  };
}

/** The equal-length window immediately before `range` (for a period-over-period delta). */
export function previousRange(range: DashboardRange): { since: Date; until: Date } {
  const first = gregorianCivilDate(range.since, range.timeZone);
  const shifted = new Date(
    Date.UTC(first.year, first.month - 1, first.day) - range.days * MS_PER_DAY,
  );
  const since = zonedTimeToUtc(
    { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1, day: shifted.getUTCDate() },
    { hour: 0, minute: 0, second: 0, ms: 0 },
    range.timeZone,
  );
  return { since, until: range.since };
}

/**
 * Turn per-day counts (as a `YYYY-MM-DD` → count map) into a gap-free series of
 * exactly `range.days` points — missing days are zero-filled so a sparse or
 * empty range still renders a complete chart.
 */
export function buildDaySeries(
  counts: Map<string, number>,
  range: DashboardRange,
): { t: string; v: number }[] {
  const out: { t: string; v: number }[] = [];
  const first = gregorianCivilDate(range.since, range.timeZone);
  for (let i = 0; i < range.days; i++) {
    // Stepped in calendar days from the window's first day, so a 23- or 25-hour
    // day still produces exactly one point.
    const day = new Date(Date.UTC(first.year, first.month - 1, first.day) + i * MS_PER_DAY);
    const key = day.toISOString().slice(0, 10);
    out.push({ t: key, v: counts.get(key) ?? 0 });
  }
  return out;
}
