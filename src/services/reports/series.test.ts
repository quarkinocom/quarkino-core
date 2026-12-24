import { describe, expect, it } from "vitest";
import { windowBounds, type PeriodOptions } from "./period.js";
import {
  buildPeriodSeries,
  comparableMeta,
  comparisonDeltas,
  comparisonWindow,
  enumeratePeriodKeys,
  shiftCalendarYears,
} from "./series.js";
import type { ReportWindow } from "./types.js";

/**
 * The series contract and its comparison windows (M43 T43.3a, T43.3b).
 *
 * The two properties worth a test each are the ones that produce a chart
 * somebody believes: a gap-free axis, and a year comparison that follows the
 * report's own calendar rather than 365 days of arithmetic.
 */

const GREGORY: PeriodOptions = { timeZone: "UTC", calendar: "gregory" };
const PERSIAN: PeriodOptions = { timeZone: "UTC", calendar: "persian" };
const ROME: PeriodOptions = { timeZone: "Europe/Rome", calendar: "gregory" };

function windowOf(fromDay: string, toDay: string, options: PeriodOptions): ReportWindow {
  const { from, to } = windowBounds(fromDay, toDay, options.timeZone);
  return { fromDay, toDay, from, to };
}

describe("enumeratePeriodKeys", () => {
  it("names every day in the window, with none missing", () => {
    const keys = enumeratePeriodKeys(windowOf("2026-03-01", "2026-03-05", GREGORY), "day", GREGORY);
    expect(keys).toEqual(["2026-03-01", "2026-03-02", "2026-03-03", "2026-03-04", "2026-03-05"]);
  });

  it("names every month across a year boundary — the one found in January", () => {
    const keys = enumeratePeriodKeys(
      windowOf("2025-11-15", "2026-02-10", GREGORY),
      "month",
      GREGORY,
    );
    expect(keys).toEqual(["2025-11", "2025-12", "2026-01", "2026-02"]);
  });

  it("names PERSIAN months over the same window, which are different months", () => {
    // 21 March is around Farvardin 1, so a window straddling it produces two
    // Persian months where a Gregorian read produces two different ones. The
    // keys genuinely differ; they are not the same buckets relabelled.
    const window = windowOf("2026-03-15", "2026-03-27", PERSIAN);
    expect(enumeratePeriodKeys(window, "month", PERSIAN)).toEqual(["1404-12", "1405-01"]);
    expect(enumeratePeriodKeys(window, "month", GREGORY)).toEqual(["2026-03"]);
  });

  it("bounds a day walk in the shop's zone, not in UTC", () => {
    // Rome is UTC+1 in March, so the window's first instant is 23:00Z the day
    // before. A UTC read would name an extra bucket that is not in the window.
    const keys = enumeratePeriodKeys(windowOf("2026-03-01", "2026-03-02", ROME), "day", ROME);
    expect(keys).toEqual(["2026-03-01", "2026-03-02"]);
  });
});

describe("buildPeriodSeries", () => {
  it("zero-fills a bucket with no data rather than leaving it out (AC2)", () => {
    const keys = ["2026-03-01", "2026-03-02", "2026-03-03"];
    const series = buildPeriodSeries(
      { key: "net", label: "Net", axis: "time", unit: "money", minorUnits: true },
      new Map([["2026-03-01", 1000]]),
      keys,
      "EUR",
    );
    expect(series.points).toEqual([
      { t: "2026-03-01", v: 1000 },
      { t: "2026-03-02", v: 0 },
      { t: "2026-03-03", v: 0 },
    ]);
    // Without these a money chart is off by a hundred and nothing in the
    // numbers says so.
    expect(series.minorUnits).toBe(true);
    expect(series.currency).toBe("EUR");
  });
});

describe("shiftCalendarYears", () => {
  it("lands on the same Gregorian day one year back", () => {
    const at = new Date("2026-06-15T12:00:00Z");
    expect(shiftCalendarYears(at, 1, GREGORY).toISOString().slice(0, 10)).toBe("2025-06-15");
  });

  it("clamps 29 February onto the nearest day of a non-leap year", () => {
    const at = new Date("2024-02-29T12:00:00Z");
    const back = shiftCalendarYears(at, 1, GREGORY).toISOString().slice(0, 10);
    // 2023 has no 29 February; the nearest existing day is what every date
    // library returns and the only answer that keeps a window a window.
    expect(back).toBe("2023-02-28");
  });

  it("follows the PERSIAN year, which is not 365 days from the Gregorian one", () => {
    const at = new Date("2026-04-10T12:00:00Z"); // 1405-01-21
    const back = shiftCalendarYears(at, 1, PERSIAN);
    const parts = new Intl.DateTimeFormat("en-u-ca-persian", {
      timeZone: "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(back);
    const field = (type: string) => parts.find((p) => p.type === type)?.value;
    expect(field("year")).toBe("1404");
    expect(field("month")).toBe("01");
    expect(field("day")).toBe("21");
  });
});

describe("comparisonWindow", () => {
  it("previous_period is the equal-length window immediately before", () => {
    const window = windowOf("2026-03-01", "2026-03-31", GREGORY);
    const previous = comparisonWindow(window, "previous_period", GREGORY)!;
    expect(previous.toDay).toBe("2026-02-28");
    expect(previous.fromDay).toBe("2026-01-29");
    // Equal length to the millisecond, so the two totals are comparable.
    expect(previous.to.getTime() - previous.from.getTime()).toBe(
      window.to.getTime() - window.from.getTime(),
    );
  });

  it("previous_year follows the calendar, including across a leap year", () => {
    const window = windowOf("2024-02-01", "2024-02-29", GREGORY);
    const previous = comparisonWindow(window, "previous_year", GREGORY)!;
    expect(previous.fromDay).toBe("2023-02-01");
    expect(previous.toDay).toBe("2023-02-28");
  });

  it("offers nothing for mode none", () => {
    expect(comparisonWindow(windowOf("2026-03-01", "2026-03-31", GREGORY), "none", GREGORY)).toBe(
      null,
    );
  });
});

describe("comparableMeta", () => {
  it("🔴 leaves amounts out between two currencies, and keeps the counts", () => {
    const euro = { currency: "EUR", grossMinor: 100, orders: 2 };
    expect(comparableMeta(euro, { currency: "USD", grossMinor: 50, orders: 1 })).toEqual({
      current: { orders: 2 },
      previous: { orders: 1 },
    });
    // Several settled in the window before: it has no one figure.
    expect(comparableMeta(euro, { currency: null, grossMinor: null, orders: 1 }).current).toEqual({
      orders: 2,
    });
    // Nothing settled in it: that is a zero, and it is compared.
    expect(comparableMeta(euro, { currency: null, grossMinor: 0, orders: 0 })).toEqual({
      current: { grossMinor: 100, orders: 2 },
      previous: { grossMinor: 0, orders: 0 },
    });
  });
});

describe("comparisonDeltas", () => {
  it("returns the delta and the percentage", () => {
    expect(comparisonDeltas({ netMinor: 1500 }, { netMinor: 1000 })).toEqual([
      { key: "netMinor", current: 1500, previous: 1000, delta: 500, percent: 50 },
    ]);
  });

  it("reports no percentage against zero rather than Infinity", () => {
    // The day a shop's first sale arrives, a client dividing by the previous
    // period would print `Infinity%`. The backend answers the question once.
    expect(comparisonDeltas({ netMinor: 1500 }, { netMinor: 0 })[0]!.percent).toBe(null);
  });
});
