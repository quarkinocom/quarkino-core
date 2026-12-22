import { describe, expect, it } from "vitest";
import { AppError } from "../../utils/app-error.js";
import { resolveWindow, type RunReportInput } from "./report.service.js";
import type { ReportDefinition } from "./types.js";

/**
 * The run window under `windowCalendar` (T62.3, #405).
 *
 * `resolveWindow` canonicalises every supplied day to the Gregorian day it
 * names, so the engine downstream — bounds, cache key, stored export request,
 * echoed output — has one spelling. These tests sit on the Persian year
 * boundary (late March, where every naive implementation fails) and on the
 * existence check that moved here when the schema's `format: "date"` became a
 * shape-only pattern.
 */

const def = { defaultRangeDays: 30 } as ReportDefinition;
const tehran = "Asia/Tehran";
const now = new Date("2026-06-15T12:00:00Z");

function windowOf(input: Omit<RunReportInput, "key">) {
  return resolveWindow(def, { key: "t", ...input }, tehran, now);
}

function keyOf(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (error) {
    return error instanceof AppError ? (error.messageKey ?? null) : null;
  }
}

describe("resolveWindow with windowCalendar (T62.3)", () => {
  it("reads a Persian window and canonicalises it to the Gregorian days it names", () => {
    // Farvardin 1405 = 21 March .. 20 April 2026 (pinned by executing Intl).
    const window = windowOf({ from: "1405-01-01", to: "1405-01-31", windowCalendar: "persian" });
    expect(window.fromDay).toBe("2026-03-21");
    expect(window.toDay).toBe("2026-04-20");
    // Bounded in Tehran (UTC+3:30): the window BEGINS at Tehran midnight.
    expect(window.from.toISOString()).toBe("2026-03-20T20:30:00.000Z");
  });

  it("two spellings of the same window resolve to identical bounds — the cache cannot tell them apart", () => {
    const persian = windowOf({ from: "1405-01-01", to: "1405-01-31", windowCalendar: "persian" });
    const gregorian = windowOf({ from: "2026-03-21", to: "2026-04-20" });
    expect(persian).toEqual(gregorian);
  });

  it("refuses a day that does not exist in the declared calendar, naming the parameter", () => {
    // 30 Esfand 1404 does not exist (common year) — refused, never rolled.
    expect(keyOf(() => windowOf({ from: "1404-12-30", windowCalendar: "persian" }))).toBe(
      "report.window_date_invalid",
    );
  });

  it("still refuses 30 February without any windowCalendar — the check ajv used to do", () => {
    // The schema pattern only knows the shape; existence is decided here, in
    // the Gregorian default, exactly as it is for Persian.
    expect(keyOf(() => windowOf({ from: "2026-02-30" }))).toBe("report.window_date_invalid");
    expect(keyOf(() => windowOf({ to: "2026-02-30" }))).toBe("report.window_date_invalid");
  });

  it("accepts 1405-02-30 as Persian while the Gregorian reading would refuse it", () => {
    // Ordibehesht has 31 days; this is the date `format: "date"` used to
    // reject at the schema layer, which is why that format had to go.
    const window = windowOf({ from: "1405-02-30", to: "1405-02-31", windowCalendar: "persian" });
    expect(window.fromDay).toBe("2026-05-20");
    expect(window.toDay).toBe("2026-05-21");
  });

  it("defaults the window from `now` untouched when nothing is supplied", () => {
    const plain = windowOf({});
    const declared = windowOf({ windowCalendar: "persian" });
    // `windowCalendar` declares how to READ supplied strings; with none
    // supplied there is nothing to read and the default window is unchanged.
    expect(declared).toEqual(plain);
    expect(plain.toDay).toBe("2026-06-15");
  });
});

describe("the default end of the window (F-568)", () => {
  it("🔴 F-568: is today in the reporting timezone, not today in UTC", () => {
    // 22:00 UTC on 15 June is 01:30 on 16 June in Tehran (UTC+3:30).
    const lateUtc = new Date("2026-06-15T22:00:00Z");
    const window = resolveWindow(def, { key: "t" }, tehran, lateUtc);
    expect(window.toDay).toBe("2026-06-16");
    expect(window.fromDay).toBe("2026-05-18");
    // And the other way round: 21:00 on the 15th in New York is 01:00 UTC on the 16th.
    const earlyUtc = new Date("2026-06-16T01:00:00Z");
    expect(resolveWindow(def, { key: "t" }, "America/New_York", earlyUtc).toDay).toBe("2026-06-15");
  });
});
