import { describe, expect, it } from "vitest";
import {
  civilDate,
  DEFAULT_REPORT_CALENDAR,
  DEFAULT_REPORT_TIME_ZONE,
  isReportCalendar,
  isSupportedTimeZone,
  periodKey,
  UTC_GREGORIAN,
  windowBounds,
  zonedTimeToUtc,
} from "./period.js";

/**
 * Period bucketing in the shop's zone and calendar (#534).
 *
 * The cases that matter are the ones at a boundary — a midnight straddle, a DST
 * transition, a Persian month that starts in the middle of a Gregorian one.
 * A test at midday would pass against the defective UTC implementation too.
 */

const ROME = { timeZone: "Europe/Rome", calendar: "gregory" } as const;
const TEHRAN_PERSIAN = { timeZone: "Asia/Tehran", calendar: "persian" } as const;

describe("periodKey — the timezone half (#534)", () => {
  // 23:30Z on the last of February is 00:30 on 1 March in Rome. The old code
  // filed this under February, which on the VAT report moves revenue between
  // filing periods.
  const straddle = new Date("2026-02-28T23:30:00.000Z");

  it("buckets a midnight straddle in the shop's zone, not UTC", () => {
    expect(periodKey(straddle, "month", ROME)).toBe("2026-03");
    expect(periodKey(straddle, "month", UTC_GREGORIAN)).toBe("2026-02");
  });

  it("moves the day, quarter and year boundaries with it", () => {
    expect(periodKey(straddle, "day", ROME)).toBe("2026-03-01");
    expect(periodKey(straddle, "quarter", ROME)).toBe("2026-Q1");
    const newYear = new Date("2025-12-31T23:30:00.000Z");
    expect(periodKey(newYear, "year", ROME)).toBe("2026");
    expect(periodKey(newYear, "year", UTC_GREGORIAN)).toBe("2025");
    expect(periodKey(newYear, "quarter", ROME)).toBe("2026-Q1");
  });

  it("keeps an ordinary midday instant where both agree", () => {
    const noon = new Date("2026-03-15T10:00:00.000Z");
    expect(periodKey(noon, "day", ROME)).toBe("2026-03-15");
    expect(periodKey(noon, "day", UTC_GREGORIAN)).toBe("2026-03-15");
  });
});

describe("periodKey — DST (#534)", () => {
  /**
   * Rome springs forward at 02:00 local on 29 March 2026, so that local day is
   * 23 hours long: it runs from 2026-03-28T23:00Z to 2026-03-29T22:00Z. A day
   * bucket must contain exactly that day's orders for the shop — not a fixed
   * 24-hour slice of UTC.
   */
  it("a shortened day contains its own orders and no more", () => {
    const firstInstant = new Date("2026-03-28T23:00:00.000Z");
    const lastInstant = new Date("2026-03-29T21:59:59.999Z");
    expect(periodKey(firstInstant, "day", ROME)).toBe("2026-03-29");
    expect(periodKey(lastInstant, "day", ROME)).toBe("2026-03-29");
    // One millisecond either side belongs to the neighbouring day.
    expect(periodKey(new Date("2026-03-28T22:59:59.999Z"), "day", ROME)).toBe("2026-03-28");
    expect(periodKey(new Date("2026-03-29T22:00:00.000Z"), "day", ROME)).toBe("2026-03-30");
  });

  it("a lengthened day does the same in the other direction", () => {
    // Rome falls back at 03:00 local on 25 October 2026: a 25-hour local day
    // from 2026-10-24T22:00Z to 2026-10-25T22:59:59.999Z.
    expect(periodKey(new Date("2026-10-24T22:00:00.000Z"), "day", ROME)).toBe("2026-10-25");
    expect(periodKey(new Date("2026-10-25T22:59:59.999Z"), "day", ROME)).toBe("2026-10-25");
    expect(periodKey(new Date("2026-10-25T23:00:00.000Z"), "day", ROME)).toBe("2026-10-26");
  });

  it("windowBounds spans exactly the local day, however long it is", () => {
    const short = windowBounds("2026-03-29", "2026-03-29", "Europe/Rome");
    expect(short.from.toISOString()).toBe("2026-03-28T23:00:00.000Z");
    expect(short.to.toISOString()).toBe("2026-03-29T21:59:59.999Z");
    expect(short.to.getTime() - short.from.getTime()).toBe(23 * 3600_000 - 1);

    const long = windowBounds("2026-10-25", "2026-10-25", "Europe/Rome");
    expect(long.to.getTime() - long.from.getTime()).toBe(25 * 3600_000 - 1);
  });
});

describe("periodKey — the Persian calendar (#534)", () => {
  /**
   * Farvardin 1 falls around 21 March, so a Persian month straddles two
   * Gregorian ones and the sums genuinely differ. This is why the calendar
   * cannot be a frontend concern: once the response says `{period, netMinor}`
   * the rows are gone and no client can re-sum them.
   */
  it("a Persian year begins in the middle of a Gregorian March", () => {
    const nowruz = new Date("2026-03-21T09:00:00.000Z");
    expect(periodKey(nowruz, "month", TEHRAN_PERSIAN)).toBe("1405-01");
    expect(periodKey(nowruz, "day", TEHRAN_PERSIAN)).toBe("1405-01-01");
    expect(periodKey(nowruz, "year", TEHRAN_PERSIAN)).toBe("1405");
  });

  it("the day before it is the last of the previous year", () => {
    const eve = new Date("2026-03-20T09:00:00.000Z");
    expect(periodKey(eve, "year", TEHRAN_PERSIAN)).toBe("1404");
    expect(periodKey(eve, "month", TEHRAN_PERSIAN)).toBe("1404-12");
    expect(periodKey(eve, "quarter", TEHRAN_PERSIAN)).toBe("1404-Q4");
    // The same instant is one single Gregorian month either way.
    expect(periodKey(eve, "month", { timeZone: "Asia/Tehran", calendar: "gregory" })).toBe(
      "2026-03",
    );
  });

  it("reads the fields by name, so the era part is not mistaken for one", () => {
    // `en-u-ca-persian` emits an `era` part (AP). A positional read of
    // formatToParts would pick it up as a field.
    expect(civilDate(new Date("2026-03-21T09:00:00.000Z"), TEHRAN_PERSIAN)).toEqual({
      year: 1405,
      month: 1,
      day: 1,
    });
  });

  it("keys sort chronologically in either calendar", () => {
    const keys = ["1405-01", "1404-12", "1405-02"].sort((a, b) => a.localeCompare(b));
    expect(keys).toEqual(["1404-12", "1405-01", "1405-02"]);
  });
});

describe("windowBounds and zone handling (#534)", () => {
  it("bounds the window in the shop's zone, not at T00:00Z", () => {
    const { from, to } = windowBounds("2026-03-01", "2026-03-31", "Europe/Rome");
    expect(from.toISOString()).toBe("2026-02-28T23:00:00.000Z");
    expect(to.toISOString()).toBe("2026-03-31T21:59:59.999Z");
  });

  it("is the plain UTC window when the shop is in UTC", () => {
    const { from, to } = windowBounds("2026-03-01", "2026-03-31", "UTC");
    expect(from.toISOString()).toBe("2026-03-01T00:00:00.000Z");
    expect(to.toISOString()).toBe("2026-03-31T23:59:59.999Z");
  });

  it("resolves a wall-clock time to the right instant on both sides of a change", () => {
    // 01:00 local on 29 March is still CET (+1); 03:00 local is already CEST (+2).
    const before = zonedTimeToUtc(
      { year: 2026, month: 3, day: 29 },
      { hour: 1, minute: 0, second: 0, ms: 0 },
      "Europe/Rome",
    );
    const after = zonedTimeToUtc(
      { year: 2026, month: 3, day: 29 },
      { hour: 3, minute: 0, second: 0, ms: 0 },
      "Europe/Rome",
    );
    expect(before.toISOString()).toBe("2026-03-29T00:00:00.000Z");
    expect(after.toISOString()).toBe("2026-03-29T01:00:00.000Z");
  });
});

describe("configuration is never fatal (#534)", () => {
  it("recognises real zones and rejects nonsense without throwing", () => {
    expect(isSupportedTimeZone("Europe/Rome")).toBe(true);
    expect(isSupportedTimeZone("UTC")).toBe(true);
    expect(isSupportedTimeZone("Mars/Olympus_Mons")).toBe(false);
    expect(isSupportedTimeZone("")).toBe(false);
  });

  it("recognises the two calendars and nothing else", () => {
    expect(isReportCalendar("gregory")).toBe(true);
    expect(isReportCalendar("persian")).toBe(true);
    expect(isReportCalendar("hebrew")).toBe(false);
    expect(isReportCalendar(undefined)).toBe(false);
  });

  it("defaults to UTC and Gregorian — an unconfigured instance is unchanged", () => {
    expect(DEFAULT_REPORT_TIME_ZONE).toBe("UTC");
    expect(DEFAULT_REPORT_CALENDAR).toBe("gregory");
    expect(UTC_GREGORIAN).toEqual({ timeZone: "UTC", calendar: "gregory" });
  });
});
