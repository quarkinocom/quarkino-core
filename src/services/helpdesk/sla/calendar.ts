/**
 * Business-hours calendars: pure arithmetic over an IANA zone (#183 D4, D-011).
 *
 * Chat uses a calendar to say whether a department is open (D5); tickets use it
 * for SLA business time (P4). Nothing here does I/O or reads the clock: every
 * function takes the instant it reasons about.
 *
 * The shape mirrors the stored `HelpdeskCalendar` (ticketing-technical §2.11),
 * so a row's Json goes through `validateCalendar` and then straight in:
 * `weekly` maps a weekday to `[start, end)` intervals in minutes from local
 * midnight, and each `holidays` entry is a local date, closed all day, or open
 * only in its own `intervals` when it has them (a special day).
 *
 * The decisions the arithmetic rests on:
 *
 * - **What "open" means.** An instant is open when its local wall-clock time,
 *   read in the calendar's zone, falls inside an interval of its local date.
 *   Every function derives from that one definition, so they cannot disagree.
 * - **Business time is real elapsed time** while open. On the autumn night the
 *   wall clock shows 02:00–03:00 for two real hours; a desk open then is open
 *   for both, and each real minute counts once: a 24/7 calendar gives exactly
 *   the calendar time between two instants, the 25-hour day included.
 *   An SLA clock measures time that passed, so a Berlin desk open 02:00–04:00
 *   on that night is open 180 minutes (approved for #183 D4). `Asia/Tehran` has
 *   had no DST since 2022, so for its instances the case does not arise.
 * - **The spring gap.** A local time that never happens is not an instant. An
 *   interval opening at 02:30 on the night the clock jumps from 02:00 to 03:00
 *   is open from the jump (03:00), when the wall clock first reads past 02:30.
 * - **No interval crosses local midnight.** `validateCalendar` refuses
 *   `end <= start`; a night shift is `[1320, 1440]` on one day and `[0, 360]` on
 *   the next, which the arithmetic treats as one stretch. `end` may be 1440, so
 *   24/7 is every weekday at `[0, 1440]`.
 * - **A budget ending on a close.** `addBusinessMinutes` returns the earliest
 *   instant by which the budget is spent: 17:00 for eight hours from 09:00, not
 *   the next morning. Zero minutes is the start itself.
 * - **The horizon.** Nothing that opens is ever more than 366 days after the
 *   last open time looked at: `nextOpening` and `addBusinessMinutes` give `null`
 *   past it, so a calendar that is never open ends the search.
 */

export const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;

/** A weekday key of `weekly`, as the stored Json spells it. */
export type Weekday = (typeof WEEKDAYS)[number];

/** `[start, end)` in minutes from local midnight; `0 <= start < end <= 1440`. */
export type MinuteInterval = readonly [start: number, end: number];

/**
 * A local date that differs from its weekday. Without `intervals` the desk is
 * closed all day; with them, `intervals` are that day's OPENING hours (a special
 * day, as "special hours" are modelled elsewhere), and an empty list is closed.
 *
 * - `{ date: "2027-03-21" }`: closed all day (Nowruz).
 * - `{ date: "2027-03-19", intervals: [[540, 780]] }`: open 09:00–13:00 only.
 */
export interface CalendarException {
  /** `YYYY-MM-DD`, a civil date in the calendar's zone. */
  readonly date: string;
  readonly intervals?: readonly MinuteInterval[];
}

export interface BusinessCalendar {
  /** An IANA zone, e.g. `Asia/Tehran`. */
  readonly timeZone: string;
  /** A missing weekday is closed. */
  readonly weekly: Readonly<Partial<Record<Weekday, readonly MinuteInterval[]>>>;
  readonly holidays?: readonly CalendarException[];
}

/** Where in the input an issue is: `["weekly", "sat", 0]`, `["holidays", 2, "date"]`. */
export type IssuePath = readonly (string | number)[];

/** What `validateCalendar` refuses. Codes only: the caller owns the words. */
export type CalendarIssue =
  | { readonly code: "malformed"; readonly path: IssuePath; readonly expected: string }
  | { readonly code: "unknown_time_zone"; readonly path: IssuePath; readonly timeZone: string }
  | { readonly code: "unknown_weekday"; readonly path: IssuePath; readonly key: string }
  | { readonly code: "minute_out_of_range"; readonly path: IssuePath; readonly value: unknown }
  | {
      readonly code: "end_not_after_start";
      readonly path: IssuePath;
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly code: "overlapping_intervals";
      readonly path: IssuePath;
      readonly overlaps: IssuePath;
    }
  | { readonly code: "invalid_date"; readonly path: IssuePath; readonly value: unknown }
  | { readonly code: "duplicate_date"; readonly path: IssuePath; readonly date: string };

export type CalendarValidation =
  | { readonly ok: true; readonly calendar: BusinessCalendar }
  | { readonly ok: false; readonly issues: readonly CalendarIssue[] };

export const NEXT_OPENING_HORIZON_DAYS = 366;

const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = 86_400_000;
const HORIZON_MS = NEXT_OPENING_HORIZON_DAYS * MS_PER_DAY;
const MINUTES_PER_DAY = 1440;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

// ---------------------------------------------------------------------------
// Zone offsets, from the platform's own tz database
// ---------------------------------------------------------------------------

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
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
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

/** The zone's offset from UTC at an instant, in ms: local wall time minus UTC. */
function offsetAt(timeZone: string, ms: number): number {
  const parts = formatterFor(timeZone).formatToParts(new Date(ms));
  const field = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((p) => p.type === type)?.value ?? "0");
  const wall = Date.UTC(
    field("year"),
    field("month") - 1,
    field("day"),
    field("hour"),
    field("minute"),
    field("second"),
  );
  // The parts carry no milliseconds, so compare against the whole second.
  return wall - Math.floor(ms / 1000) * 1000;
}

/**
 * The end of the constant-offset stretch that starts at `from`, looked for at
 * most a day ahead: the first ms at which the offset differs, or `from + 1 day`.
 * Zones change offset at most twice a year, never twice in one day.
 */
function offsetStretchEnd(timeZone: string, from: number, offset: number): number {
  let hi = from + MS_PER_DAY;
  if (offsetAt(timeZone, hi) === offset) return hi;
  let lo = from;
  while (hi - lo > 1) {
    const mid = lo + Math.floor((hi - lo) / 2);
    if (offsetAt(timeZone, mid) === offset) lo = mid;
    else hi = mid;
  }
  return hi;
}

// ---------------------------------------------------------------------------
// The open set
// ---------------------------------------------------------------------------

/** A validated calendar, indexed once: merged intervals per weekday and per exception date. */
interface CalendarIndex {
  readonly weekly: readonly (readonly MinuteInterval[])[];
  readonly exceptions: ReadonlyMap<string, readonly MinuteInterval[]>;
}

const indexes = new WeakMap<BusinessCalendar, CalendarIndex>();

/** Sorted, with overlapping or touching intervals joined, so nothing is counted twice. */
function merged(intervals: readonly MinuteInterval[]): readonly MinuteInterval[] {
  const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const [start, end] of sorted) {
    const last = out.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else out.push([start, end]);
  }
  return out;
}

function indexOf(cal: BusinessCalendar): CalendarIndex {
  let index = indexes.get(cal);
  if (!index) {
    const exceptions = new Map<string, readonly MinuteInterval[]>();
    for (const holiday of cal.holidays ?? []) {
      exceptions.set(holiday.date, merged(holiday.intervals ?? []));
    }
    index = { weekly: WEEKDAYS.map((day) => merged(cal.weekly[day] ?? [])), exceptions };
    indexes.set(cal, index);
  }
  return index;
}

/** The intervals of one local date, given as whole days since 1970-01-01 of wall time. */
function intervalsOfLocalDay(index: CalendarIndex, localDay: number): readonly MinuteInterval[] {
  const date = new Date(localDay * MS_PER_DAY).toISOString().slice(0, 10);
  // 1970-01-01 was a Thursday, index 4 of WEEKDAYS. The weekday is the LOCAL
  // date's, never the UTC one's: in Tehran the two differ for 3.5 hours a day.
  return index.exceptions.get(date) ?? index.weekly[(((localDay + 4) % 7) + 7) % 7] ?? [];
}

interface SpanOptions {
  /** Stop once the walk reaches this instant. */
  readonly until?: number;
  /** Stop when nothing has been open for this long. */
  readonly maxGap?: number;
}

/**
 * The open spans `[a, b)` in UTC ms from `from` on, in order and disjoint
 * (adjacent spans are not joined, which costs the callers nothing). The walk
 * goes one constant-offset stretch at a time: inside one, wall time is UTC plus
 * a constant, so a local interval maps onto it by a subtraction. A repeated
 * hour is two stretches that both cover the same wall times; a skipped hour is
 * wall time no stretch covers.
 */
function* openSpans(
  cal: BusinessCalendar,
  from: number,
  options: SpanOptions,
): Generator<readonly [number, number]> {
  const index = indexOf(cal);
  const until = options.until ?? Number.POSITIVE_INFINITY;
  const maxGap = options.maxGap ?? Number.POSITIVE_INFINITY;
  let cursor = from;
  let lastOpen = from;
  while (cursor < until && cursor - lastOpen <= maxGap) {
    const offset = offsetAt(cal.timeZone, cursor);
    const stretchEnd = Math.min(offsetStretchEnd(cal.timeZone, cursor, offset), until);
    const wallFrom = cursor + offset;
    const wallTo = stretchEnd + offset;
    const lastDay = Math.floor((wallTo - 1) / MS_PER_DAY);
    for (let day = Math.floor(wallFrom / MS_PER_DAY); day <= lastDay; day++) {
      const midnight = day * MS_PER_DAY;
      for (const [start, end] of intervalsOfLocalDay(index, day)) {
        const a = Math.max(midnight + start * MS_PER_MINUTE, wallFrom);
        const b = Math.min(midnight + end * MS_PER_MINUTE, wallTo);
        if (a < b) {
          lastOpen = b - offset;
          yield [a - offset, b - offset];
        }
      }
    }
    cursor = stretchEnd;
  }
}

function instant(value: Date, name: string): number {
  const ms = value.getTime();
  if (!Number.isFinite(ms)) throw new RangeError(`${name} is not a valid date`);
  return ms;
}

// ---------------------------------------------------------------------------
// The arithmetic
// ---------------------------------------------------------------------------

/**
 * Whether the calendar is open at an instant.
 *
 * @param cal a calendar `validateCalendar` accepted.
 * @throws RangeError when `at` is an invalid date.
 */
export function isOpenAt(cal: BusinessCalendar, at: Date): boolean {
  const ms = instant(at, "at");
  for (const [a] of openSpans(cal, ms, { until: ms + 1 })) return a === ms;
  return false;
}

/**
 * The first open instant at or after `from`: `from` itself when open, `null`
 * when nothing opens within 366 days.
 *
 * @throws RangeError when `from` is an invalid date.
 */
export function nextOpening(cal: BusinessCalendar, from: Date): Date | null {
  const ms = instant(from, "from");
  for (const [a] of openSpans(cal, ms, { until: ms + HORIZON_MS })) return new Date(a);
  return null;
}

/**
 * The earliest instant by which `minutes` of open time have passed since
 * `start`: an SLA due date, or an expected wait. Zero minutes is `start`.
 * Fractions of a minute count, to the millisecond. `null` when the calendar
 * stays closed for more than 366 days before the budget is spent.
 *
 * @throws RangeError when `start` is invalid or `minutes` is negative or not finite.
 */
export function addBusinessMinutes(
  cal: BusinessCalendar,
  start: Date,
  minutes: number,
): Date | null {
  const ms = instant(start, "start");
  if (!Number.isFinite(minutes) || minutes < 0) {
    throw new RangeError("minutes must be a finite number, zero or more");
  }
  let remaining = Math.round(minutes * MS_PER_MINUTE);
  if (remaining === 0) return new Date(ms);
  for (const [a, b] of openSpans(cal, ms, { maxGap: HORIZON_MS })) {
    if (b - a >= remaining) return new Date(a + remaining);
    remaining -= b - a;
  }
  return null;
}

/**
 * The open time between two instants, in minutes, exact to the millisecond (a
 * fraction is kept, so `addBusinessMinutes` can take it back). Negative when
 * `to` is before `from`.
 *
 * @throws RangeError when either instant is invalid.
 */
export function businessMinutesBetween(cal: BusinessCalendar, from: Date, to: Date): number {
  const a = instant(from, "from");
  const b = instant(to, "to");
  // `0 - x`, not `-x`: an empty reversed range is 0, never -0.
  if (b < a) return 0 - businessMinutesBetween(cal, to, from);
  let total = 0;
  for (const [x, y] of openSpans(cal, a, { until: b })) total += y - x;
  return total / MS_PER_MINUTE;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A zone Intl knows by name. Intl also takes a bare offset (`+03:30`), which is
 * not an IANA zone and has no DST rules to follow, so it is refused here.
 */
function isKnownTimeZone(timeZone: string): boolean {
  if (/^[+-]/.test(timeZone)) return false;
  try {
    formatterFor(timeZone);
    return true;
  } catch {
    return false;
  }
}

function isCivilDate(value: string): boolean {
  const match = DATE_PATTERN.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

function isMinute(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= MINUTES_PER_DAY;
}

/** One day's intervals: each well formed, and none overlapping another (touching is fine). */
function validateIntervals(
  value: unknown,
  path: IssuePath,
  issues: CalendarIssue[],
): MinuteInterval[] {
  if (!Array.isArray(value)) {
    issues.push({ code: "malformed", path, expected: "an array of [start, end] intervals" });
    return [];
  }
  const good: { interval: MinuteInterval; at: number }[] = [];
  value.forEach((item: unknown, at) => {
    const here = [...path, at];
    if (!Array.isArray(item) || item.length !== 2) {
      issues.push({ code: "malformed", path: here, expected: "[start, end]" });
      return;
    }
    const [start, end] = item as unknown[];
    let fine = true;
    for (const [minute, which] of [
      [start, 0],
      [end, 1],
    ] as const) {
      if (!isMinute(minute)) {
        issues.push({ code: "minute_out_of_range", path: [...here, which], value: minute });
        fine = false;
      }
    }
    if (!fine) return;
    const interval: MinuteInterval = [start as number, end as number];
    if (interval[1] <= interval[0]) {
      issues.push({
        code: "end_not_after_start",
        path: here,
        start: interval[0],
        end: interval[1],
      });
      return;
    }
    good.push({ interval, at });
  });
  const sorted = [...good].sort((x, y) => x.interval[0] - y.interval[0]);
  for (let i = 1; i < sorted.length; i++) {
    const previous = sorted[i - 1];
    const current = sorted[i];
    if (previous && current && current.interval[0] < previous.interval[1]) {
      issues.push({
        code: "overlapping_intervals",
        path: [...path, current.at],
        overlaps: [...path, previous.at],
      });
    }
  }
  return sorted.map((entry) => entry.interval);
}

/**
 * Checks a calendar from outside (a request body, a stored row's Json) and
 * returns every issue, not the first; on success, the calendar with each day's
 * intervals sorted. Never throws.
 */
export function validateCalendar(input: unknown): CalendarValidation {
  const issues: CalendarIssue[] = [];
  if (!isRecord(input)) {
    return { ok: false, issues: [{ code: "malformed", path: [], expected: "an object" }] };
  }

  const { timeZone, weekly, holidays } = input;
  if (typeof timeZone !== "string") {
    issues.push({ code: "malformed", path: ["timeZone"], expected: "an IANA zone name" });
  } else if (!isKnownTimeZone(timeZone)) {
    issues.push({ code: "unknown_time_zone", path: ["timeZone"], timeZone });
  }

  const outWeekly: Partial<Record<Weekday, readonly MinuteInterval[]>> = {};
  if (!isRecord(weekly)) {
    issues.push({ code: "malformed", path: ["weekly"], expected: "an object keyed by weekday" });
  } else {
    for (const [key, value] of Object.entries(weekly)) {
      if (!(WEEKDAYS as readonly string[]).includes(key)) {
        issues.push({ code: "unknown_weekday", path: ["weekly", key], key });
        continue;
      }
      outWeekly[key as Weekday] = validateIntervals(value, ["weekly", key], issues);
    }
  }

  const outHolidays: CalendarException[] = [];
  if (holidays !== undefined) {
    if (!Array.isArray(holidays)) {
      issues.push({ code: "malformed", path: ["holidays"], expected: "an array" });
    } else {
      const seen = new Set<string>();
      holidays.forEach((entry: unknown, at) => {
        if (!isRecord(entry)) {
          issues.push({
            code: "malformed",
            path: ["holidays", at],
            expected: "{ date, intervals? }",
          });
          return;
        }
        const { date, intervals } = entry;
        if (typeof date !== "string" || !isCivilDate(date)) {
          issues.push({ code: "invalid_date", path: ["holidays", at, "date"], value: date });
          return;
        }
        if (seen.has(date)) {
          issues.push({ code: "duplicate_date", path: ["holidays", at, "date"], date });
          return;
        }
        seen.add(date);
        if (intervals === undefined) {
          outHolidays.push({ date });
        } else {
          const checked = validateIntervals(intervals, ["holidays", at, "intervals"], issues);
          outHolidays.push({ date, intervals: checked });
        }
      });
    }
  }

  if (issues.length > 0) return { ok: false, issues };
  return {
    ok: true,
    calendar: { timeZone: timeZone as string, weekly: outWeekly, holidays: outHolidays },
  };
}
