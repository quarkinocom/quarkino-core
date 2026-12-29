/**
 * Period bucketing for the reports, in the shop's own timezone and calendar
 * (#534).
 *
 * ## Why the backend does this at all
 *
 * The usual advice — store UTC, format at the edge — is about rendering an
 * INSTANT. A report does not render an instant: it GROUPS by period, and
 * grouping is calendar arithmetic that happens before any data reaches a
 * client. Once the response says `{period: "2026-03", netMinor: …}` the
 * individual orders are gone; a client can relabel that period but it cannot
 * re-sum it. So the timezone and the calendar have to be decided here, on the
 * side that still has the rows.
 *
 * That is also why the calendar cannot be pushed to the frontend "later":
 * Farvardin 1 falls around 21 March, so a Persian month straddles two Gregorian
 * months and the totals genuinely differ — they are not the same numbers with
 * different labels. Please do not "simplify" this into a formatting concern.
 *
 * ## The timezone half is a live defect, not a nicety
 *
 * Before this, bucketing used `getUTCFullYear()`/`getUTCMonth()`. An order paid
 * at 2026-02-28T23:30Z is 1 March in Rome and was filed under February. On the
 * VAT report that moves revenue between filing periods, silently.
 *
 * ## Implementation
 *
 * `Intl` with a `timeZone` and a `calendar`, which Node 26's full ICU already
 * ships — no dependency, and the DST rules are the platform's rather than ours.
 * Formatters are memoised because a report walks every settled order in the
 * window and constructing one per row is the expensive part.
 */

export type Granularity = "day" | "month" | "quarter" | "year";

// Defined in utils so the list layer can declare them too; re-exported here,
// where every report-side reader already imports them from.
import { REPORT_CALENDARS, type ReportCalendar } from "../../utils/calendars.js";
export { REPORT_CALENDARS, type ReportCalendar };

/**
 * The fallback when the setting is missing or unusable. UTC is chosen so an
 * unconfigured instance behaves exactly as it did before this change rather
 * than shifting everyone's figures by a surprise.
 */
export const DEFAULT_REPORT_TIME_ZONE = "UTC";
export const DEFAULT_REPORT_CALENDAR: ReportCalendar = "gregory";

export interface PeriodOptions {
  timeZone: string;
  calendar: ReportCalendar;
}

export const UTC_GREGORIAN: PeriodOptions = {
  timeZone: DEFAULT_REPORT_TIME_ZONE,
  calendar: DEFAULT_REPORT_CALENDAR,
};

/**
 * The zones ICU has recognised. Asking it builds a formatter, about 30 µs, and
 * the answer never changes while a process lives. Only a zone ICU knows is
 * kept, so a wrong one cannot fill the set.
 */
const supportedTimeZones = new Set<string>();

/** Whether ICU recognises this zone. A report never fails for want of config. */
export function isSupportedTimeZone(timeZone: string): boolean {
  if (supportedTimeZones.has(timeZone)) return true;
  try {
    new Intl.DateTimeFormat("en", { timeZone });
    supportedTimeZones.add(timeZone);
    return true;
  } catch {
    return false;
  }
}

export function isReportCalendar(value: unknown): value is ReportCalendar {
  return typeof value === "string" && (REPORT_CALENDARS as readonly string[]).includes(value);
}

const dateFormatters = new Map<string, Intl.DateTimeFormat>();

function dateFormatter({ timeZone, calendar }: PeriodOptions): Intl.DateTimeFormat {
  const id = `${timeZone}|${calendar}`;
  let formatter = dateFormatters.get(id);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(`en-u-ca-${calendar}`, {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    dateFormatters.set(id, formatter);
  }
  return formatter;
}

export interface CivilDate {
  year: number;
  month: number;
  day: number;
}

/**
 * The civil date this instant falls on, in the given zone and calendar.
 *
 * `formatToParts` is used rather than parsing a formatted string because the
 * part order is locale-dependent — and because the Persian calendar emits an
 * `era` part (`AP`) that a positional read would mistake for a field.
 */
export function civilDate(at: Date, options: PeriodOptions): CivilDate {
  const parts = dateFormatter(options).formatToParts(at);
  let year = 0;
  let month = 0;
  let day = 0;
  for (const part of parts) {
    if (part.type === "year") year = Number(part.value);
    else if (part.type === "month") month = Number(part.value);
    else if (part.type === "day") day = Number(part.value);
  }
  return { year, month, day };
}

/**
 * The Gregorian civil date of an instant — the MECHANISM spelling, not a
 * calendar decision (#405, T62.2).
 *
 * Every caller of this function is doing arithmetic that is either
 * calendar-invariant or Gregorian-native, and must not follow the instance
 * calendar:
 *
 *   - a day BOUNDARY: a Persian and a Gregorian day both begin at local
 *     midnight, so "start of this day" has one answer in any calendar;
 *   - a value fed to `zonedTimeToUtc` or to `Date.UTC` day-stepping, both of
 *     which interpret their civil arguments as Gregorian — handing either a
 *     Persian civil date would be a silent thousand-year shift, not a
 *     conversion.
 *
 * A caller whose RESULT should follow the instance calendar (a period label, a
 * month boundary a person was promised) must resolve `PeriodOptions` and call
 * `civilDate` instead. The structural test in
 * `test/unit/calendar-pinning.test.ts` forbids spelling this as a
 * `calendar: "gregory"` literal anywhere outside this module, so the pin is
 * visible as this function's name at every site that needs it.
 */
export function gregorianCivilDate(at: Date, timeZone: string): CivilDate {
  return civilDate(at, { timeZone, calendar: "gregory" });
}

/**
 * The Gregorian civil day this instant falls on, as `YYYY-MM-DD`.
 *
 * One spelling of a question three places were asking separately — the price
 * series (T55.1b), the visit fold (M44) and the sale window (T55.8) each had
 * their own four-line copy, and three copies of "what day is it there" is three
 * chances for one of them to drift into UTC.
 *
 * Always Gregorian: this is a KEY, not a display, and a stored day that changed
 * calendar with a setting would be unreadable against every row written before
 * the change.
 */
export function civilDayKey(at: Date, timeZone: string): string {
  const { year, month, day } = gregorianCivilDate(at, timeZone);
  return [
    String(year).padStart(4, "0"),
    String(month).padStart(2, "0"),
    String(day).padStart(2, "0"),
  ].join("-");
}

/**
 * A sortable period stamp for the chosen granularity.
 *
 * The shape is the same in either calendar (`1405-01` sorts as `2026-01` does),
 * so the report's ordering needs no calendar-specific comparison. Quarters are
 * months 1–3, 4–6, 7–9, 10–12 in both — the Persian year is twelve months too.
 */
export function periodKey(at: Date, granularity: Granularity, options: PeriodOptions): string {
  const { year, month, day } = civilDate(at, options);
  const yyyy = String(year).padStart(4, "0");
  switch (granularity) {
    case "year":
      return yyyy;
    case "quarter":
      return `${yyyy}-Q${Math.floor((month - 1) / 3) + 1}`;
    case "month":
      return `${yyyy}-${String(month).padStart(2, "0")}`;
    case "day":
      return `${yyyy}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  }
}

const offsetFormatters = new Map<string, Intl.DateTimeFormat>();

function offsetFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = offsetFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    offsetFormatters.set(timeZone, formatter);
  }
  return formatter;
}

/** The zone's offset from UTC, in milliseconds, at a given instant. */
function offsetMs(timeZone: string, at: Date): number {
  const parts = offsetFormatter(timeZone).formatToParts(at);
  const field = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? "0");
  const asIfUtc = Date.UTC(
    field("year"),
    field("month") - 1,
    field("day"),
    field("hour"),
    field("minute"),
    field("second"),
  );
  // The formatted parts carry no milliseconds, so compare against whole seconds.
  return asIfUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/**
 * The instant at which a given wall-clock time occurs in a zone.
 *
 * Two passes: the first offset is looked up from the naive guess, the second
 * from the corrected instant. That second pass is what makes a date adjacent to
 * a DST transition come out right, because the offset on one side of the change
 * is not the offset on the other.
 *
 * On a spring-forward gap the named wall-clock time does not exist; the result
 * is then the instant the clock jumps to, which is the only sensible answer and
 * matches what every date library does.
 */
export function zonedTimeToUtc(
  civil: { year: number; month: number; day: number },
  time: { hour: number; minute: number; second: number; ms: number },
  timeZone: string,
): Date {
  const naive = Date.UTC(
    civil.year,
    civil.month - 1,
    civil.day,
    time.hour,
    time.minute,
    time.second,
    time.ms,
  );
  const first = offsetMs(timeZone, new Date(naive));
  const second = offsetMs(timeZone, new Date(naive - first));
  return new Date(naive - second);
}

/** Lexicographic order of two civil dates in ONE calendar: -1, 0 or 1. */
export function compareCivilDates(a: CivilDate, b: CivilDate): number {
  if (a.year !== b.year) return a.year > b.year ? 1 : -1;
  if (a.month !== b.month) return a.month > b.month ? 1 : -1;
  if (a.day !== b.day) return a.day > b.day ? 1 : -1;
  return 0;
}

/**
 * The bounds a civil-date INPUT must sit inside before any conversion
 * arithmetic runs (T62.3 AC 6).
 *
 * Checked FIRST, so a hostile value — year 999999, a negative month — is
 * refused by three integer comparisons and never reaches the bounded search
 * below. The year window is generous (Gregorian 1000–3000 covers Persian
 * 379–2379 and then some) because the goal is to bound the arithmetic, not to
 * validate business rules; a filter on a shop that opened in 2024 refuses
 * 1024 downstream on its own terms.
 */
export function isPlausibleCivilDate(civil: CivilDate): boolean {
  return (
    Number.isInteger(civil.year) &&
    civil.year >= 1000 &&
    civil.year <= 3000 &&
    Number.isInteger(civil.month) &&
    civil.month >= 1 &&
    civil.month <= 12 &&
    Number.isInteger(civil.day) &&
    civil.day >= 1 &&
    civil.day <= 31
  );
}

const MS_PER_DAY = 86_400_000;

/**
 * The Gregorian civil day on which a civil date in ANOTHER calendar falls, in
 * a zone — the INPUT direction `Intl` does not provide (T62.3, #405).
 *
 * `Intl` formats an instant into a calendar; nothing standard parses one back.
 * So the conversion inverts `civilDate` by bounded search: start from an
 * epoch-anchored estimate (Persian year + 621, Farvardin ≈ 21 March), read the
 * guess back through the SAME formatter the rest of the system trusts, and
 * step by the civil difference until the target day is under the probe. The
 * estimate lands within days, each step shrinks the gap, and the iteration
 * cap is a hard bound (AC 6) rather than a loop that a crafted date can spin.
 *
 * Every probe is re-anchored to 12:00 in the zone before stepping, so a step
 * of one day is always one CIVIL day — stepping raw milliseconds across a DST
 * transition can cross two midnights or none, and this is the same
 * walk-at-midday discipline `schedule-cadence.ts` uses.
 *
 * Returns `null` for a date that does not exist — Esfand 30 of a common
 * Persian year, 30 February — detected when a single-day step walks past the
 * target without landing on it (AC 4: refused, never rolled forward). The
 * caller owns the refusal message, because only the caller knows the field
 * name.
 */
export function toGregorianCivil(target: CivilDate, options: PeriodOptions): CivilDate | null {
  if (!isPlausibleCivilDate(target)) return null;
  if (options.calendar === "gregory") {
    // Direct construction, with the read-back that catches a rolled date:
    // `Date.UTC(2026, 1, 30)` silently becomes 2 March, and silence is the
    // failure mode this function exists to remove.
    const probe = new Date(Date.UTC(target.year, target.month - 1, target.day, 12));
    if (
      probe.getUTCFullYear() !== target.year ||
      probe.getUTCMonth() + 1 !== target.month ||
      probe.getUTCDate() !== target.day
    ) {
      return null;
    }
    return target;
  }

  // Epoch-anchored first guess: Farvardin 1 of Persian year Y falls in
  // Gregorian year Y + 621, around 21 March; months estimated at 30 days.
  let guess = new Date(
    Date.UTC(target.year + 621, 2, 21, 12) +
      ((target.month - 1) * 30 + (target.day - 1)) * MS_PER_DAY,
  );
  let lastSign = 0;
  let lastStep = 0;
  for (let i = 0; i < 96; i += 1) {
    const cur = civilDate(guess, options);
    const sign = compareCivilDates(target, cur);
    if (sign === 0) return gregorianCivilDate(guess, options.timeZone);
    // A one-day step that lands on the OTHER side of the target has walked
    // through the day the target should occupy: the date does not exist.
    // This catches a search whose estimate has converged to ±1 (Mehr 31); a
    // nonexistent day whose estimate keeps re-firing wider (Esfand 30 of a
    // common year oscillates ±6) never trips it and is refused by the
    // iteration cap below instead. Two refusal paths, one contract: null.
    if (lastSign !== 0 && sign !== lastSign && Math.abs(lastStep) === 1) return null;
    const estimate =
      (target.year - cur.year) * 365 + (target.month - cur.month) * 30 + (target.day - cur.day);
    // Step by the estimate when it agrees with the true direction, else by
    // one day — the weighted estimate can be zero or wrong-signed near a
    // month boundary (a 31-day Farvardin against the 30-day weight).
    const step = estimate !== 0 && Math.sign(estimate) === sign ? estimate : sign;
    const anchor = gregorianCivilDate(guess, options.timeZone);
    const shifted = new Date(
      Date.UTC(anchor.year, anchor.month - 1, anchor.day, 12) + step * MS_PER_DAY,
    );
    guess = zonedTimeToUtc(
      {
        year: shifted.getUTCFullYear(),
        month: shifted.getUTCMonth() + 1,
        day: shifted.getUTCDate(),
      },
      { hour: 12, minute: 0, second: 0, ms: 0 },
      options.timeZone,
    );
    lastSign = sign;
    lastStep = step;
  }
  // Unreachable for in-bounds inputs — the estimate converges in a handful of
  // steps — but a bound that returns rather than throws keeps the contract
  // total: no input may loop, and no input may crash a request (AC 6).
  return null;
}

/** A civil date as the `YYYY-MM-DD` string the window contract speaks. */
export function civilToIsoDay(civil: CivilDate): string {
  return [
    String(civil.year).padStart(4, "0"),
    String(civil.month).padStart(2, "0"),
    String(civil.day).padStart(2, "0"),
  ].join("-");
}

/**
 * Turn the inclusive `from`/`to` day strings into the instants that bound them
 * IN THE SHOP'S ZONE.
 *
 * This half matters as much as the bucketing. If the window still began at
 * `T00:00:00Z` while the buckets were Rome days, the first hour of the range
 * would be missing from its own report — a boundary disagreeing with itself,
 * which is worse than a boundary that is merely in the wrong zone.
 *
 * The two dates stay GREGORIAN ISO (`YYYY-MM-DD`) whatever the report calendar:
 * the window is an absolute range being selected, while the calendar decides
 * how the instants inside it are grouped. A Persian-calendar report over a
 * Gregorian window therefore has partial months at each end, exactly as a
 * Gregorian report over 15 March–15 April would.
 */
export function windowBounds(
  fromDay: string,
  toDay: string,
  timeZone: string,
): { from: Date; to: Date } {
  const parse = (day: string): CivilDate => {
    const [year, month, date] = day.split("-").map(Number);
    return { year: year ?? 0, month: month ?? 1, day: date ?? 1 };
  };
  return {
    from: zonedTimeToUtc(parse(fromDay), { hour: 0, minute: 0, second: 0, ms: 0 }, timeZone),
    to: zonedTimeToUtc(parse(toDay), { hour: 23, minute: 59, second: 59, ms: 999 }, timeZone),
  };
}
