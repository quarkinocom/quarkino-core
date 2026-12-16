import { describe, expect, it } from "vitest";
import {
  civilDate,
  civilToIsoDay,
  isPlausibleCivilDate,
  toGregorianCivil,
  zonedTimeToUtc,
  type CivilDate,
  type PeriodOptions,
} from "./period.js";

/**
 * The input direction: a civil date plus a calendar becomes an instant
 * (T62.3, #405).
 *
 * `Intl` formats and does not parse, so `toGregorianCivil` inverts it by
 * bounded search. These tests sit on the two boundaries where every naive
 * implementation fails — the Persian new year, and a DST transition — and the
 * whole-year property test is the one that makes "it works on the dates I
 * tried" into "it round-trips for every date that exists".
 *
 * Persian civil facts used here were pinned by executing Intl in this runtime:
 * 1 Farvardin 1405 = 2026-03-21 · Esfand 1404 has 29 days (common year) ·
 * Esfand 1403 has 30 (leap: 1403-12-30 = 2025-03-20).
 */

const tehranPersian: PeriodOptions = { timeZone: "Asia/Tehran", calendar: "persian" };
const romePersian: PeriodOptions = { timeZone: "Europe/Rome", calendar: "persian" };
const utcGregorian: PeriodOptions = { timeZone: "UTC", calendar: "gregory" };

/** The instant that begins the returned Gregorian civil day in the zone. */
function startOfDay(civil: CivilDate, timeZone: string): Date {
  return zonedTimeToUtc(civil, { hour: 0, minute: 0, second: 0, ms: 0 }, timeZone);
}

describe("toGregorianCivil — the Persian new year boundary (AC 2)", () => {
  it("1 Farvardin 1405 begins on 21 March 2026 in Tehran", () => {
    const g = toGregorianCivil({ year: 1405, month: 1, day: 2 }, tehranPersian);
    expect(g).toEqual({ year: 2026, month: 3, day: 22 });
    const nowruz = toGregorianCivil({ year: 1405, month: 1, day: 1 }, tehranPersian);
    expect(nowruz).toEqual({ year: 2026, month: 3, day: 21 });
    // And the instant that begins that day is Tehran midnight, 3:30 earlier
    // in UTC — the day boundary, not a label.
    expect(startOfDay(nowruz!, "Asia/Tehran").toISOString()).toBe("2026-03-20T20:30:00.000Z");
  });

  it("29 Esfand 1404 — the last day of a common year — is 20 March 2026", () => {
    expect(toGregorianCivil({ year: 1404, month: 12, day: 29 }, tehranPersian)).toEqual({
      year: 2026,
      month: 3,
      day: 20,
    });
  });
});

describe("toGregorianCivil — a date adjacent to a DST transition (AC 2)", () => {
  it("9 Farvardin 1405 in Rome is 29 March 2026, the spring-forward day, and its start is CET midnight", () => {
    // Rome springs forward on 2026-03-29: the civil day is 23 hours long.
    const g = toGregorianCivil({ year: 1405, month: 1, day: 9 }, romePersian);
    expect(g).toEqual({ year: 2026, month: 3, day: 29 });
    // Midnight is before the clocks change, so UTC+1 — a conversion that
    // stepped raw milliseconds across the gap lands an hour out.
    expect(startOfDay(g!, "Europe/Rome").toISOString()).toBe("2026-03-28T23:00:00.000Z");
    // And the day after the transition begins at UTC+2.
    const after = toGregorianCivil({ year: 1405, month: 1, day: 10 }, romePersian);
    expect(startOfDay(after!, "Europe/Rome").toISOString()).toBe("2026-03-29T22:00:00.000Z");
  });
});

describe("toGregorianCivil — dates that do not exist are refused, never rolled (AC 4)", () => {
  it("Esfand 30 exists in a leap year (1403) and not in a common one (1404)", () => {
    expect(toGregorianCivil({ year: 1403, month: 12, day: 30 }, tehranPersian)).toEqual({
      year: 2025,
      month: 3,
      day: 20,
    });
    expect(toGregorianCivil({ year: 1404, month: 12, day: 30 }, tehranPersian)).toBeNull();
  });

  it("day 31 of a 30-day Persian month (Mehr) is refused", () => {
    // Months 7–11 have 30 days; a just-add-days implementation rolls this
    // into Aban 1 and files the operator's window under the wrong month.
    expect(toGregorianCivil({ year: 1405, month: 7, day: 31 }, tehranPersian)).toBeNull();
  });

  it("30 February is refused in the Gregorian calendar too — one rule, both calendars", () => {
    expect(toGregorianCivil({ year: 2026, month: 2, day: 30 }, utcGregorian)).toBeNull();
    expect(toGregorianCivil({ year: 2024, month: 2, day: 29 }, utcGregorian)).toEqual({
      year: 2024,
      month: 2,
      day: 29,
    });
  });
});

describe("toGregorianCivil — hostile inputs are bounded before any search (AC 6)", () => {
  it.each([
    ["year 999999", { year: 999_999, month: 1, day: 1 }],
    ["negative month", { year: 1405, month: -2, day: 1 }],
    ["month 13", { year: 1405, month: 13, day: 1 }],
    ["day 40", { year: 1405, month: 1, day: 40 }],
    ["day 0", { year: 1405, month: 1, day: 0 }],
    ["fractional day", { year: 1405, month: 1, day: 1.5 }],
    ["NaN year", { year: Number.NaN, month: 1, day: 1 }],
  ])("%s is refused by the bounds check", (_label, civil) => {
    expect(isPlausibleCivilDate(civil)).toBe(false);
    expect(toGregorianCivil(civil, tehranPersian)).toBeNull();
    expect(toGregorianCivil(civil, utcGregorian)).toBeNull();
  });
});

describe("toGregorianCivil — the whole-year round trip (AC 1)", () => {
  it("every day of Persian 1404 and 1405 round-trips: civilDate(convert(d)) === d", () => {
    // Walk the two years that bracket the boundary all the other tests sit
    // on. Enumerate real days by stepping instants and reading them back, so
    // the corpus is exactly the days that exist — then convert each civil
    // date independently and require the instant that begins it to read back
    // as the same civil date. 730 days; the memoised formatters make it cheap.
    let checked = 0;
    const start = Date.UTC(2025, 2, 21, 12); // 1 Farvardin 1404
    for (let i = 0; i < 731; i += 1) {
      const probe = new Date(start + i * 86_400_000);
      const persian = civilDate(probe, tehranPersian);
      if (persian.year < 1404 || persian.year > 1405) continue;
      const gregorian = toGregorianCivil(persian, tehranPersian);
      expect(gregorian, civilToIsoDay(persian)).not.toBeNull();
      const roundTripped = civilDate(startOfDay(gregorian!, "Asia/Tehran"), tehranPersian);
      expect(roundTripped, civilToIsoDay(persian)).toEqual(persian);
      checked += 1;
    }
    // The corpus, asserted: two Persian years are 730 or 731 days, and a walk
    // that silently visited fewer has stopped proving the property.
    expect(checked).toBeGreaterThanOrEqual(730);
  });

  it("every day of Gregorian 2026 round-trips through the gregory branch", () => {
    let checked = 0;
    for (let i = 0; i < 366; i += 1) {
      const probe = new Date(Date.UTC(2026, 0, 1, 12) + i * 86_400_000);
      const civil = civilDate(probe, utcGregorian);
      if (civil.year !== 2026) continue;
      const converted = toGregorianCivil(civil, utcGregorian);
      expect(converted).toEqual(civil);
      checked += 1;
    }
    expect(checked).toBe(365);
  });
});
