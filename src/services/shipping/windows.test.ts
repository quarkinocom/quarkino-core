import { describe, expect, it } from "vitest";
import {
  isDateBookable,
  resolveBookableDates,
  todayInTimezone,
  type DeliveryWindowConfig,
} from "./windows.js";

/**
 * The delivery-window calendar (M29 T29.22) — pure, tested against a frozen
 * clock, a configured timezone and a DST boundary.
 */

const base: DeliveryWindowConfig = {
  leadDays: 0,
  maxAdvanceDays: 14,
  closedWeekdays: [],
  holidays: [],
  cutoffTime: null,
  timezone: "UTC",
};

const cfg = (over: Partial<DeliveryWindowConfig>): DeliveryWindowConfig => ({ ...base, ...over });

describe("resolveBookableDates", () => {
  it("AC1 — lead days, closed weekdays and a holiday are all skipped", () => {
    // Mon 2026-08-17 (a Monday) at 09:00 UTC.
    const now = new Date("2026-08-17T09:00:00Z");
    // leadDays 2 ⇒ earliest is Wed 08-19; closed Thu(4)/Fri(5); holiday 08-24.
    const dates = resolveBookableDates(
      cfg({ leadDays: 2, maxAdvanceDays: 10, closedWeekdays: [4, 5], holidays: ["2026-08-24"] }),
      now,
    );
    // Window is today+2 .. today+10 = 08-19 .. 08-27, minus Thu/Fri and 08-24.
    expect(dates).toEqual([
      "2026-08-19", // Wed
      "2026-08-22", // Sat
      "2026-08-23", // Sun
      // 08-24 Mon is a holiday → skipped
      "2026-08-25", // Tue
      "2026-08-26", // Wed
      // 08-20 Thu, 08-21 Fri, 08-27 Thu → closed weekdays
    ]);
    // Thursdays and Fridays never appear.
    expect(dates).not.toContain("2026-08-20");
    expect(dates).not.toContain("2026-08-21");
    expect(dates).not.toContain("2026-08-24");
  });

  it("AC2 — the cut-off pushes the earliest date one day forward", () => {
    const before = new Date("2026-08-17T12:00:00Z"); // 12:00, before 14:00
    const after = new Date("2026-08-17T15:00:00Z"); // 15:00, past 14:00
    const config = cfg({ leadDays: 1, maxAdvanceDays: 5, cutoffTime: "14:00" });
    // leadDays 1: before cut-off ⇒ earliest is 08-18; after ⇒ 08-19.
    expect(resolveBookableDates(config, before)[0]).toBe("2026-08-18");
    expect(resolveBookableDates(config, after)[0]).toBe("2026-08-19");
  });

  it("AC9 — 'today' and the cut-off are read in the method's timezone, not the server's", () => {
    // 23:30 UTC on 08-17 is already 01:30 on 08-18 in Rome (summer, UTC+2), and
    // 01:30 is BEFORE the 14:00 Rome cut-off. So Rome's earliest is its own
    // "today", 08-18 — while a UTC method at the same instant is on the 17th and
    // already past 14:00 UTC, pushing its earliest to 08-18 via the cut-off. The
    // two agree on the date for opposite reasons, which is the whole point: each
    // is computed in its own zone.
    const now = new Date("2026-08-17T23:30:00Z");
    const rome = cfg({
      leadDays: 0,
      maxAdvanceDays: 3,
      cutoffTime: "14:00",
      timezone: "Europe/Rome",
    });
    expect(resolveBookableDates(rome, now)[0]).toBe("2026-08-18"); // Rome today, pre-cutoff
    const utc = cfg({ leadDays: 0, maxAdvanceDays: 3, cutoffTime: "14:00", timezone: "UTC" });
    expect(resolveBookableDates(utc, now)[0]).toBe("2026-08-18"); // UTC 17th, post-cutoff
    // And the zones genuinely disagree on what "today" is: turn the cut-off off,
    // and Rome starts a full day ahead of UTC.
    expect(resolveBookableDates({ ...rome, cutoffTime: null }, now)[0]).toBe("2026-08-18");
    expect(resolveBookableDates({ ...utc, cutoffTime: null }, now)[0]).toBe("2026-08-17");
  });

  it("crosses a spring-forward DST boundary without dropping or shifting a day", () => {
    // Europe/Rome springs forward on 2026-03-29. A window spanning it must keep
    // producing consecutive calendar dates.
    const now = new Date("2026-03-27T08:00:00Z");
    const dates = resolveBookableDates(
      cfg({ leadDays: 0, maxAdvanceDays: 5, timezone: "Europe/Rome" }),
      now,
    );
    expect(dates).toEqual([
      "2026-03-27",
      "2026-03-28",
      "2026-03-29", // the DST day itself is still bookable
      "2026-03-30",
      "2026-03-31",
      "2026-04-01",
    ]);
  });

  it("returns an empty list when the whole window is closed", () => {
    const now = new Date("2026-08-17T09:00:00Z");
    expect(resolveBookableDates(cfg({ leadDays: 20, maxAdvanceDays: 10 }), now)).toEqual([]);
  });

  it("isDateBookable agrees with the list", () => {
    const now = new Date("2026-08-17T09:00:00Z");
    const config = cfg({ leadDays: 1, maxAdvanceDays: 3, closedWeekdays: [4, 5] });
    expect(isDateBookable(config, "2026-08-18", now)).toBe(true); // Tue
    expect(isDateBookable(config, "2026-08-20", now)).toBe(false); // Thu, closed
    expect(isDateBookable(config, "2026-08-17", now)).toBe(false); // before lead
  });
});

/**
 * "Today" is a question about where the courier is (#763).
 *
 * The over-subscription report only names dates an operator can still act on,
 * and at 01:00 in Rome it is still yesterday in UTC — a slot over-subscribed
 * for that day is very much still today's problem.
 */
describe("todayInTimezone", () => {
  it("reads the calendar day in the given zone, not the server's", () => {
    // 2026-03-01T23:30Z: already the 2nd in Rome, still the 1st in New York.
    const instant = new Date("2026-03-01T23:30:00Z");
    expect(todayInTimezone(instant, "UTC")).toBe("2026-03-01");
    expect(todayInTimezone(instant, "Europe/Rome")).toBe("2026-03-02");
    expect(todayInTimezone(instant, "America/New_York")).toBe("2026-03-01");
  });

  it("pads month and day, so the string sorts and compares as a date", () => {
    // The value is compared against `slotDate` with `gte` in Postgres, so a
    // single-digit month would silently order wrong.
    expect(todayInTimezone(new Date("2026-01-05T12:00:00Z"), "UTC")).toBe("2026-01-05");
  });
});
