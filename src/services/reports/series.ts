import {
  civilDate,
  compareCivilDates,
  gregorianCivilDate,
  periodKey,
  zonedTimeToUtc,
} from "./period.js";
import type { Granularity, PeriodOptions } from "./period.js";
import type { ReportSeries, ReportSeriesSpec, ReportWindow } from "./types.js";

/**
 * The series contract's arithmetic (M43 T43.3a) and the comparison windows
 * built on it (T43.3b).
 *
 * `buildDaySeries` in the dashboard's `range.ts` already does the zero-filling
 * for a DAY axis over a day-counted window. This is the same idea for a
 * report's window and granularity — and it goes through `period.ts` for every
 * boundary, so a month bucket is a month in the shop's zone and calendar
 * rather than a UTC one relabelled.
 *
 * ## Why the zero-fill is not cosmetic
 *
 * A chart drawn from the buckets that happen to have data draws a straight
 * line across a gap, which reads as "steady" where the truth is "nothing
 * happened". Every point between the window's ends is present, and a bucket
 * with no rows is zero.
 */

const MS_PER_DAY = 86_400_000;

/**
 * A hard bound on the day-by-day walk below. Ten years of daily buckets is far
 * past any report anybody reads, and an unbounded loop over a window somebody
 * typed wrong is the kind of thing that takes a process down.
 */
const MAX_WALK_DAYS = 3660;

/**
 * Every period key in the window, in order, with none missing.
 *
 * Walked a calendar day at a time rather than by adding a month to a date: a
 * Persian month is 29, 30 or 31 days and a Gregorian one 28 to 31, and the
 * only definition of "the next bucket" that is right in both calendars is
 * "the key of the next day, when it differs".
 */
export function enumeratePeriodKeys(
  window: ReportWindow,
  granularity: Granularity,
  options: PeriodOptions,
): string[] {
  const keys: string[] = [];
  let seen = "";
  // The walk STEPS in Gregorian civil days (T62.2 disposition: keep-Gregorian,
  // mechanism) — the keys it emits come from `periodKey` with the report's own
  // calendar, two lines down.
  const start = gregorianCivilDate(window.from, options.timeZone);
  for (let i = 0; i < MAX_WALK_DAYS; i += 1) {
    const day = new Date(Date.UTC(start.year, start.month - 1, start.day) + i * MS_PER_DAY);
    const at = zonedTimeToUtc(
      { year: day.getUTCFullYear(), month: day.getUTCMonth() + 1, day: day.getUTCDate() },
      { hour: 12, minute: 0, second: 0, ms: 0 },
      options.timeZone,
    );
    if (at.getTime() > window.to.getTime()) break;
    const key = periodKey(at, granularity, options);
    if (key !== seen) {
      keys.push(key);
      seen = key;
    }
  }
  return keys;
}

/**
 * A gap-free time series from per-period values.
 *
 * The spec is the definition's own declaration, so the unit and the
 * minor-unit flag reach the panel from one place rather than being re-stated
 * at each call site.
 */
export function buildPeriodSeries(
  spec: ReportSeriesSpec,
  values: Map<string, number>,
  keys: readonly string[],
  currency?: string,
): ReportSeries {
  return {
    key: spec.key,
    label: spec.label,
    axis: spec.axis,
    unit: spec.unit,
    ...(spec.minorUnits ? { minorUnits: true } : {}),
    ...(currency ? { currency } : {}),
    points: keys.map((t) => ({ t, v: values.get(t) ?? 0 })),
  };
}

/** A categorical series — the axis is the row labels, in the rows' own order. */
export function buildCategorySeries(
  spec: ReportSeriesSpec,
  points: readonly { t: string; v: number }[],
  currency?: string,
): ReportSeries {
  return {
    key: spec.key,
    label: spec.label,
    axis: spec.axis,
    unit: spec.unit,
    ...(spec.minorUnits ? { minorUnits: true } : {}),
    ...(currency ? { currency } : {}),
    points: points.map((p) => ({ ...p })),
  };
}

/** What a run is being compared against (T43.3b). */
export const COMPARISON_MODES = ["none", "previous_period", "previous_year"] as const;
export type ComparisonMode = (typeof COMPARISON_MODES)[number];

/**
 * Move an instant back `years` in the REPORT'S calendar.
 *
 * A Persian year is 365 or 366 days and does not line up with a Gregorian one,
 * so "the same period last year" cannot be a fixed subtraction. The civil date
 * is read in the report's calendar, the year is decremented, and the instant
 * that lands on it is found by stepping days — one or two steps in practice,
 * because the first guess is never more than a day or two out.
 *
 * A day that does not exist in the target year — 29 February, or 30 Esfand of
 * a common Persian year — clamps to the nearest day that does, which is what
 * every date library does and the only answer that keeps the window a window.
 */
export function shiftCalendarYears(at: Date, years: number, options: PeriodOptions): Date {
  const from = civilDate(at, options);
  const target = { year: from.year - years, month: from.month, day: from.day };
  let guess = new Date(at.getTime() - years * 365 * MS_PER_DAY);
  let previousSign = 0;
  for (let i = 0; i < 400; i += 1) {
    const civil = civilDate(guess, options);
    const sign = compareCivilDates(civil, target);
    if (sign === 0) return guess;
    // A sign flip means the target day does not exist in that year; the guess
    // either side of it is the nearest one that does.
    if (previousSign !== 0 && sign !== previousSign) return guess;
    previousSign = sign;
    guess = new Date(guess.getTime() - sign * MS_PER_DAY);
  }
  return guess;
}

/**
 * The window a comparison run covers.
 *
 * `previous_period` is the equal-length window immediately before this one —
 * the same rule `previousRange` applies to the dashboard's tiles, restated
 * here because a report's window is a pair of days rather than a day count.
 * `previous_year` follows the report's calendar, which is the whole reason
 * D43.1 put the calendar in the contract.
 */
export function comparisonWindow(
  window: ReportWindow,
  mode: ComparisonMode,
  options: PeriodOptions,
): ReportWindow | null {
  if (mode === "none") return null;
  if (mode === "previous_year") {
    const from = shiftCalendarYears(window.from, 1, options);
    const to = shiftCalendarYears(window.to, 1, options);
    return { fromDay: isoDay(from), toDay: isoDay(to), from, to };
  }
  // Equal length, ending the instant the current window begins.
  const span = window.to.getTime() - window.from.getTime();
  const to = new Date(window.from.getTime() - 1);
  const from = new Date(to.getTime() - span);
  return { fromDay: isoDay(from), toDay: isoDay(to), from, to };
}

function isoDay(at: Date): string {
  return at.toISOString().slice(0, 10);
}

/** The delta between two totals, and the percentage where one is expressible. */
export interface ComparisonDelta {
  key: string;
  current: number;
  previous: number;
  delta: number;
  /** Null when the previous figure is zero — a percentage of nothing is not one. */
  percent: number | null;
}

/** The currency a report states its own totals in, when its `meta` names one. */
function totalsCurrency(meta: Record<string, unknown>): string | null {
  const code = meta.currency ?? meta.windowCurrency;
  return typeof code === "string" ? code : null;
}

/**
 * The numeric half of two runs' `meta`, as far as the two can be set against
 * each other. Amounts are left out of both when the runs state them in two
 * currencies, or when one settled in several and has no single total: euros
 * against dollars is a percentage of nothing. Counts are compared either way.
 */
export function comparableMeta(
  current: Record<string, unknown>,
  previous: Record<string, unknown>,
): { current: Record<string, number>; previous: Record<string, number> } {
  const [now, before] = [totalsCurrency(current), totalsCurrency(previous)];
  const twoCurrencies = now !== null && before !== null && now !== before;
  const out = { current: {} as Record<string, number>, previous: {} as Record<string, number> };
  for (const [key, value] of Object.entries(current)) {
    if (typeof value !== "number") continue;
    if (key.endsWith("Minor") && (twoCurrencies || previous[key] === null)) continue;
    out.current[key] = value;
    if (typeof previous[key] === "number") out.previous[key] = previous[key];
  }
  return out;
}

/**
 * Compute the delta HERE rather than leaving it to the panel.
 *
 * Two clients computing a percentage change from the same two numbers will
 * eventually disagree about the zero case, and the one that divides by it will
 * print `Infinity%` on the day a shop's first sale arrives.
 */
export function comparisonDeltas(
  current: Record<string, number>,
  previous: Record<string, number>,
): ComparisonDelta[] {
  return Object.keys(current).map((key) => {
    const now = current[key] ?? 0;
    const before = previous[key] ?? 0;
    return {
      key,
      current: now,
      previous: before,
      delta: now - before,
      percent: before === 0 ? null : Math.round(((now - before) / before) * 10000) / 100,
    };
  });
}
