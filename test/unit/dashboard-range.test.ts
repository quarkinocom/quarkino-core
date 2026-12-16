import { describe, expect, it } from "vitest";
import {
  buildDaySeries,
  previousRange,
  resolveRange,
  startOfZonedDay,
  zonedDayKey,
} from "../../src/services/dashboard/range.js";

/**
 * A dashboard day is the SHOP's day (#536).
 *
 * It used to be UTC — documented and deterministic, and wrong for every
 * instance not in it. #534 moved the reports to the shop's `reports_timezone`,
 * and two surfaces showing the same business different days is worse than
 * either being wrong consistently.
 */

const ROME = "Europe/Rome";
const TEHRAN = "Asia/Tehran";

describe("a day belongs to the shop, not to UTC", () => {
  it("puts a late-evening instant in the shop's day, not the next one (AC1)", () => {
    // 22:30 UTC on the 4th is 00:30 on the 5th in Rome (summer, +02:00). The
    // two zones disagree about which DAY this is, which is the whole point.
    const instant = new Date("2026-08-04T22:30:00Z");
    expect(zonedDayKey(instant, "UTC")).toBe("2026-08-04");
    expect(zonedDayKey(instant, ROME)).toBe("2026-08-05");
    // Tehran is +03:30, so the same instant is already the 5th there too.
    expect(zonedDayKey(instant, TEHRAN)).toBe("2026-08-05");
  });

  it("starts the day at local midnight, whatever the offset", () => {
    const start = startOfZonedDay(new Date("2026-08-04T22:30:00Z"), ROME);
    // Midnight in Rome on the 5th is 22:00 UTC on the 4th.
    expect(start.toISOString()).toBe("2026-08-04T22:00:00.000Z");
  });

  it("a window of N days is N of the shop's days, ending today", () => {
    const now = new Date("2026-08-04T22:30:00Z"); // the 5th, in Rome
    const range = resolveRange(7, now, ROME);
    expect(range.days).toBe(7);
    expect(range.timeZone).toBe(ROME);
    // Seven days ending on the 5th starts on the 30th of July, at Rome midnight.
    expect(zonedDayKey(range.since, ROME)).toBe("2026-07-30");
    expect(range.since.toISOString()).toBe("2026-07-29T22:00:00.000Z");
  });
});

describe("a day that is not 24 hours long (AC2)", () => {
  it("still produces exactly one bucket per day across the spring transition", () => {
    // Rome springs forward on 2026-03-29: that local day is 23 hours long.
    const now = new Date("2026-03-30T10:00:00Z");
    const range = resolveRange(7, now, ROME);
    const series = buildDaySeries(new Map(), range);
    expect(series).toHaveLength(7);
    expect(series.map((p) => p.t)).toEqual([
      "2026-03-24",
      "2026-03-25",
      "2026-03-26",
      "2026-03-27",
      "2026-03-28",
      "2026-03-29", // the 23-hour day — one point, not two and not none
      "2026-03-30",
    ]);
  });

  it("still produces exactly one bucket per day across the autumn transition", () => {
    // Rome falls back on 2026-10-25: that local day is 25 hours long. Fixed
    // millisecond arithmetic would slide the window and emit a repeat.
    const now = new Date("2026-10-26T10:00:00Z");
    const series = buildDaySeries(new Map(), resolveRange(7, now, ROME));
    expect(series.map((p) => p.t)).toEqual([
      "2026-10-20",
      "2026-10-21",
      "2026-10-22",
      "2026-10-23",
      "2026-10-24",
      "2026-10-25", // the 25-hour day
      "2026-10-26",
    ]);
    expect(new Set(series.map((p) => p.t)).size).toBe(7);
  });

  it("keeps the previous window the same number of days, in the same zone", () => {
    const range = resolveRange(7, new Date("2026-03-30T10:00:00Z"), ROME);
    const previous = previousRange(range);
    expect(previous.until).toEqual(range.since);
    expect(zonedDayKey(previous.since, ROME)).toBe("2026-03-17");
  });
});

describe("the dashboard and the reports agree about today (AC3)", () => {
  it("keys a day the way `reports/period.ts` keys it", async () => {
    const { periodKey } = await import("../../src/services/reports/period.js");
    for (const zone of [ROME, TEHRAN, "UTC", "America/New_York"]) {
      for (const iso of [
        "2026-08-04T22:30:00Z",
        "2026-01-01T00:00:00Z",
        "2026-03-29T01:30:00Z",
        "2026-12-31T23:59:59Z",
      ]) {
        const at = new Date(iso);
        // Same instant, same zone, same day — because it is the same function
        // underneath. A second implementation of "what day is it there" is how
        // the two surfaces came to disagree in the first place.
        expect(zonedDayKey(at, zone), `${zone} ${iso}`).toBe(
          periodKey(at, "day", { timeZone: zone, calendar: "gregory" }),
        );
      }
    }
  });
});
