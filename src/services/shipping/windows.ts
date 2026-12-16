/**
 * The delivery-window calendar (M29 T29.22) — pure, so it is unit-tested against
 * a frozen clock and a DST boundary without a database. It answers one question:
 * given a method's window rules and "now", which calendar dates may a customer
 * book a delivery on?
 *
 * Everything is calendar arithmetic anchored at UTC noon, so adding days never
 * drifts across a daylight-saving change; the configured timezone is used ONLY
 * to read what "today" and "the time now" are for the customer's courier — a
 * cut-off at 14:00 Europe/Rome is 14:00 in Rome, not on the server (AC9).
 */

/** A plain calendar date, timezone-free. */
interface CalendarDate {
  y: number;
  m: number; // 1–12
  d: number;
}

/** The window rules, mirrored from `ShippingWindowConfig` but dependency-free. */
export interface DeliveryWindowConfig {
  /** Days of preparation before the earliest bookable date (0 = same day). */
  leadDays: number;
  /** How far ahead booking is open, counted from today. */
  maxAdvanceDays: number;
  /** Weekdays the courier does not deliver, 0=Sunday … 6=Saturday. */
  closedWeekdays: number[];
  /** Specific closed dates, ISO `yyyy-mm-dd` (holidays). */
  holidays: string[];
  /** `HH:MM` in `timezone`, past which today no longer counts as a prep day. */
  cutoffTime: string | null;
  /** IANA timezone the rules are read in, e.g. `Europe/Rome`. */
  timezone: string;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

export function toIsoDate(date: CalendarDate): string {
  return `${date.y}-${pad2(date.m)}-${pad2(date.d)}`;
}

/** The weekday of a calendar date (0=Sun…6=Sat) — a property of the date alone. */
function weekdayOf(date: CalendarDate): number {
  return new Date(Date.UTC(date.y, date.m - 1, date.d, 12)).getUTCDay();
}

/** Adds `n` days to a calendar date. UTC-noon anchored, so DST cannot shift it. */
function addDays(date: CalendarDate, n: number): CalendarDate {
  const dt = new Date(Date.UTC(date.y, date.m - 1, date.d, 12));
  dt.setUTCDate(dt.getUTCDate() + n);
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
}

/** Reads the wall-clock date and minute-of-day at `now` in the given timezone. */
function wallClockInTz(now: Date, timezone: string): CalendarDate & { minutes: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? "0");
  return {
    y: get("year"),
    m: get("month"),
    d: get("day"),
    minutes: get("hour") * 60 + get("minute"),
  };
}

/**
 * Today's date where the courier is, as `yyyy-mm-dd` (#763).
 *
 * A delivery that has not happened yet is the only kind an operator can still
 * act on, and "yet" is a question about the method's timezone rather than the
 * server's. At 01:00 in Rome it is still the previous day in UTC, and a slot
 * over-subscribed for that day is very much still today's problem.
 */
export function todayInTimezone(now: Date, timezone: string): string {
  return toIsoDate(wallClockInTz(now, timezone));
}

/** Parses `HH:MM` to minutes since midnight, or null if malformed. */
function parseHhMm(value: string | null): number | null {
  if (!value) return null;
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const h = Number(match[1]);
  const min = Number(match[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

/**
 * The calendar dates a customer may book, in ascending order (M29 T29.22).
 *
 * Lead days push the earliest date forward; if `now` is already past the
 * cut-off in the method's timezone, today no longer counts as a prep day, so the
 * earliest date moves one further (AC2). Closed weekdays and holidays are then
 * removed (AC1), and nothing beyond `maxAdvanceDays` from today is offered.
 */
export function resolveBookableDates(config: DeliveryWindowConfig, now: Date): string[] {
  const today = wallClockInTz(now, config.timezone);
  const cutoff = parseHhMm(config.cutoffTime);
  const pastCutoff = cutoff !== null && today.minutes >= cutoff;

  const startOffset = Math.max(0, config.leadDays) + (pastCutoff ? 1 : 0);
  const maxOffset = Math.max(0, config.maxAdvanceDays);

  const closed = new Set(config.closedWeekdays);
  const holidays = new Set(config.holidays);

  const dates: string[] = [];
  for (let offset = startOffset; offset <= maxOffset; offset++) {
    const date = addDays(today, offset);
    if (closed.has(weekdayOf(date))) continue;
    const iso = toIsoDate(date);
    if (holidays.has(iso)) continue;
    dates.push(iso);
  }
  return dates;
}

/** Whether a given ISO date is bookable under the config at `now` (checkout guard). */
export function isDateBookable(config: DeliveryWindowConfig, iso: string, now: Date): boolean {
  return resolveBookableDates(config, now).includes(iso);
}
