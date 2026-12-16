import { describe, expect, it } from "vitest";
import type { PeriodOptions } from "./period.js";
import { nextRunAfter, scheduledWindow, type CadenceSpec } from "./schedule-cadence.js";

/**
 * When a schedule fires (M43 T43.3c; calendar threaded in T62.2, #405).
 *
 * The assertions worth having are all about the clock being the SHOP's. An
 * hour's drift is the failure nobody attributes to the right cause: the report
 * still arrives, its window is still a whole number of days, and only somebody
 * reconciling two copies of it ever notices.
 *
 * The Persian cases sit on the calendar BOUNDARY (late March, where the two
 * calendars disagree about which month it is) on purpose: a mid-month date
 * passes against an implementation that ignores the calendar entirely, so a
 * test there asserts nothing. Every Persian civil fact below was pinned by
 * executing Intl in this runtime, not read from a table:
 * 1 Farvardin 1405 = 2026-03-21 · 1 Ordibehesht 1405 = 2026-04-21 ·
 * Esfand 1404 is 29 days (a common year).
 */
const daily: CadenceSpec = {
  cadence: "DAILY",
  sendAtMinute: 7 * 60,
  dayOfWeek: null,
  dayOfMonth: null,
};

const rome: PeriodOptions = { timeZone: "Europe/Rome", calendar: "gregory" };
const utc: PeriodOptions = { timeZone: "UTC", calendar: "gregory" };
/** Tehran is UTC+3:30 with no DST since 2022, so 07:00 local is 03:30Z. */
const tehranPersian: PeriodOptions = { timeZone: "Asia/Tehran", calendar: "persian" };

describe("nextRunAfter", () => {
  it("fires at the wall-clock time in the reporting timezone, not in UTC", () => {
    // Rome is UTC+2 in July, so 07:00 local is 05:00Z.
    const at = nextRunAfter(daily, new Date("2026-07-01T00:00:00Z"), rome);
    expect(at.toISOString()).toBe("2026-07-01T05:00:00.000Z");
  });

  it("follows the zone across a DST change rather than drifting an hour", () => {
    // Rome is UTC+1 in January: the same 07:00 local is 06:00Z.
    const winter = nextRunAfter(daily, new Date("2026-01-01T00:00:00Z"), rome);
    expect(winter.toISOString()).toBe("2026-01-01T06:00:00.000Z");
  });

  it("is STRICTLY after the instant given, so a finished run cannot re-arm itself", () => {
    const previous = new Date("2026-07-01T05:00:00.000Z");
    const next = nextRunAfter(daily, previous, rome);
    expect(next.getTime()).toBeGreaterThan(previous.getTime());
    expect(next.toISOString()).toBe("2026-07-02T05:00:00.000Z");
  });

  it("finds the named weekday in the shop's zone", () => {
    const monday: CadenceSpec = { ...daily, cadence: "WEEKLY", dayOfWeek: 1 };
    // 2026-07-01 is a Wednesday; the next Monday is the 6th.
    const at = nextRunAfter(monday, new Date("2026-07-01T00:00:00Z"), rome);
    expect(at.toISOString()).toBe("2026-07-06T05:00:00.000Z");
  });

  it("finds the named day of the month, and reaches February", () => {
    const monthly: CadenceSpec = { ...daily, cadence: "MONTHLY", dayOfMonth: 28 };
    const at = nextRunAfter(monthly, new Date("2026-02-01T00:00:00Z"), utc);
    // The cap at 28 is what makes this true of every month, February included.
    expect(at.toISOString()).toBe("2026-02-28T07:00:00.000Z");
  });

  it("crosses a month boundary when the named day has already passed", () => {
    const monthly: CadenceSpec = { ...daily, cadence: "MONTHLY", dayOfMonth: 3 };
    const at = nextRunAfter(monthly, new Date("2026-07-10T00:00:00Z"), utc);
    expect(at.toISOString()).toBe("2026-08-03T07:00:00.000Z");
  });

  it("takes midnight as a send time rather than treating 0 as unset", () => {
    const midnight: CadenceSpec = { ...daily, sendAtMinute: 0 };
    const at = nextRunAfter(midnight, new Date("2026-07-01T12:00:00Z"), utc);
    expect(at.toISOString()).toBe("2026-07-02T00:00:00.000Z");
  });
});

describe("nextRunAfter in the Persian calendar (T62.2 AC 5)", () => {
  const firstOfMonth: CadenceSpec = { ...daily, cadence: "MONTHLY", dayOfMonth: 1 };

  it("'the 1st of the month' means Farvardin 1, not 1 March or 1 April", () => {
    // 10 March 2026 is mid-Esfand 1404. The next Persian month begins at
    // Nowruz — 1 Farvardin 1405 = 21 March 2026 — NOT on the Gregorian 1 April
    // a pinned-calendar implementation would pick, and 07:00 Tehran is 03:30Z.
    const at = nextRunAfter(firstOfMonth, new Date("2026-03-10T00:00:00Z"), tehranPersian);
    expect(at.toISOString()).toBe("2026-03-21T03:30:00.000Z");
  });

  it("the same instant under a Gregorian calendar still fires on 1 April — the setting is load-bearing", () => {
    const at = nextRunAfter(firstOfMonth, new Date("2026-03-10T00:00:00Z"), {
      timeZone: "Asia/Tehran",
      calendar: "gregory",
    });
    // 07:00 Tehran on 1 April 2026 — Tehran is 3:30 ahead of UTC, so 03:30Z.
    expect(at.toISOString()).toBe("2026-04-01T03:30:00.000Z");
    // And the civil day in the shop's own zone reads as the 1st:
    expect(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tehran" }).format(at)).toBe(
      "2026-04-01",
    );
  });

  it("crosses into the NEXT Persian month once Farvardin 1 has passed", () => {
    // 22 March 2026 = 2 Farvardin 1405; the next firing of "the 1st" is
    // 1 Ordibehesht 1405 = 21 April 2026.
    const at = nextRunAfter(firstOfMonth, new Date("2026-03-22T12:00:00Z"), tehranPersian);
    expect(at.toISOString()).toBe("2026-04-21T03:30:00.000Z");
  });

  it("dayOfMonth 28 exists in Esfand of a common year (1404 has 29 days)", () => {
    const late: CadenceSpec = { ...daily, cadence: "MONTHLY", dayOfMonth: 28 };
    // 28 Esfand 1404 = 19 March 2026.
    const at = nextRunAfter(late, new Date("2026-03-01T00:00:00Z"), tehranPersian);
    expect(at.toISOString()).toBe("2026-03-19T03:30:00.000Z");
  });

  it("DAILY and WEEKLY are calendar-invariant: Persian and Gregorian produce the same instants", () => {
    // Both calendars begin days at local midnight and share the seven-day
    // week, so the calendar may change WHICH day a monthly schedule means but
    // never when a day or a weekday begins. Asserted as exact equality across
    // a late-March boundary window, where a calendar-dependent implementation
    // would diverge.
    const monday: CadenceSpec = { ...daily, cadence: "WEEKLY", dayOfWeek: 1 };
    for (const spec of [daily, monday]) {
      for (const after of ["2026-03-19T00:00:00Z", "2026-03-21T10:00:00Z"]) {
        const persian = nextRunAfter(spec, new Date(after), tehranPersian);
        const gregorian = nextRunAfter(spec, new Date(after), {
          timeZone: "Asia/Tehran",
          calendar: "gregory",
        });
        expect(persian.toISOString()).toBe(gregorian.toISOString());
      }
    }
  });
});

describe("scheduledWindow", () => {
  it("ends YESTERDAY, so a delivered report is a statement about a closed period", () => {
    // A window including today would make Monday's copy of the report differ
    // from the same report opened on Tuesday.
    expect(scheduledWindow(new Date("2026-07-10T05:00:00Z"), 7, "UTC")).toEqual({
      from: "2026-07-03",
      to: "2026-07-09",
    });
  });

  it("takes yesterday from the shop's zone, not from UTC", () => {
    // 00:30 in Rome on the 10th is still the 9th in UTC. The window must be the
    // one the shop would call "the last seven days", which ends on the 9th.
    expect(scheduledWindow(new Date("2026-07-09T22:30:00Z"), 7, "Europe/Rome")).toEqual({
      from: "2026-07-03",
      to: "2026-07-09",
    });
  });

  it("a one-day window is yesterday alone", () => {
    expect(scheduledWindow(new Date("2026-07-10T05:00:00Z"), 1, "UTC")).toEqual({
      from: "2026-07-09",
      to: "2026-07-09",
    });
  });
});
