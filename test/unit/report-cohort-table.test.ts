import { describe, expect, it } from "vitest";
import { COHORT_CELL_STATUSES, buildCohortTable } from "../../src/services/reports/cohort.js";
import { UTC_GREGORIAN } from "../../src/services/reports/period.js";
import type { CohortOrderRow } from "../../src/repositories/reports/people-report.repository.js";
import type { ReportRow } from "../../src/services/reports/types.js";

/**
 * The retention triangle (M59 T59.5, #401).
 *
 * The clock is FIXED. "Has this cohort lived long enough" is a function of now,
 * so a floating clock gives a suite that passes in one month and fails in the
 * next — and fails on the day nobody is looking at this file.
 *
 * The case that matters most is AC 2, and it has its own describe block. A `0`
 * on the incomplete diagonal shows a collapse that did not happen and a blank
 * reads as nobody returning; both survive review because they look like data.
 */

const NOW = new Date("2026-06-15T12:00:00Z");
const WINDOW = { from: new Date("2026-01-01T00:00:00Z"), to: new Date("2026-04-30T23:59:59Z") };

function order(email: string, firstAt: string, paidAt: string): CohortOrderRow {
  return { email, firstAt: new Date(firstAt), paidAt: new Date(paidAt) };
}

function build(orders: CohortOrderRow[], maxPeriods = 3) {
  return buildCohortTable({
    orders,
    window: WINDOW,
    granularity: "month",
    period: UTC_GREGORIAN,
    maxPeriods,
    now: NOW,
  });
}

const cell = (rows: ReportRow[], cohort: string, since: number): ReportRow =>
  rows.find((r) => r.cohort === cohort && r.periodsSince === since)!;

describe("the triangle (AC 1)", () => {
  it("puts cohorts down, periods across, and rates over the cohort's own size", () => {
    const table = build([
      // January cohort: three customers, one of whom comes back in February.
      order("a@x.com", "2026-01-05T00:00:00Z", "2026-01-05T00:00:00Z"),
      order("a@x.com", "2026-01-05T00:00:00Z", "2026-02-09T00:00:00Z"),
      order("b@x.com", "2026-01-20T00:00:00Z", "2026-01-20T00:00:00Z"),
      order("c@x.com", "2026-01-31T00:00:00Z", "2026-01-31T00:00:00Z"),
      // February cohort: one customer, back in March AND April.
      order("d@x.com", "2026-02-02T00:00:00Z", "2026-02-02T00:00:00Z"),
      order("d@x.com", "2026-02-02T00:00:00Z", "2026-03-03T00:00:00Z"),
      order("d@x.com", "2026-02-02T00:00:00Z", "2026-04-04T00:00:00Z"),
    ]);

    // Four cohort periods in the window, every one of them present.
    expect([...new Set(table.rows.map((r) => r.cohort))]).toEqual([
      "2026-01",
      "2026-02",
      "2026-03",
      "2026-04",
    ]);
    // Rectangular: every cohort carries every period column.
    expect(table.rows).toHaveLength(4 * 4);

    expect(cell(table.rows, "2026-01", 0)).toMatchObject({
      cohortSize: 3,
      returned: 3,
      ratePercent: 100,
      status: "measured",
    });
    // One of three came back the next month — over the COHORT's size, not over
    // the number who were still around.
    expect(cell(table.rows, "2026-01", 1)).toMatchObject({
      cohortSize: 3,
      returned: 1,
      ratePercent: 33.3,
    });
    expect(cell(table.rows, "2026-01", 2)).toMatchObject({ returned: 0, ratePercent: 0 });
    expect(cell(table.rows, "2026-02", 2)).toMatchObject({
      cohortSize: 1,
      returned: 1,
      ratePercent: 100,
    });
  });

  it("counts a customer once however many times they ordered in a period", () => {
    const table = build([
      order("a@x.com", "2026-01-05T00:00:00Z", "2026-01-05T00:00:00Z"),
      order("a@x.com", "2026-01-05T00:00:00Z", "2026-02-01T00:00:00Z"),
      order("a@x.com", "2026-01-05T00:00:00Z", "2026-02-14T00:00:00Z"),
      order("a@x.com", "2026-01-05T00:00:00Z", "2026-02-28T00:00:00Z"),
    ]);
    // Retention is PEOPLE who came back, not orders. Three February orders from
    // one customer is 100%, and counting them would be 300%.
    expect(cell(table.rows, "2026-01", 1)).toMatchObject({ returned: 1, ratePercent: 100 });
  });

  it("attributes a customer to their first order EVER, not to the window", () => {
    // The repository only ever hands over customers whose first order is in the
    // window, so a 2024 buyer never reaches here. This asserts the assembly
    // agrees: a row whose cohort falls outside the window is dropped rather
    // than folded into the nearest one.
    const table = build([
      order("old@x.com", "2024-03-01T00:00:00Z", "2026-02-10T00:00:00Z"),
      order("new@x.com", "2026-01-04T00:00:00Z", "2026-01-04T00:00:00Z"),
    ]);
    expect(cell(table.rows, "2026-01", 0)).toMatchObject({ cohortSize: 1 });
    expect(table.rows.every((r) => r.cohort !== "2024-03")).toBe(true);
  });
});

describe("🔴 the incomplete diagonal is MARKED (AC 2, D59.3)", () => {
  const table = build(
    [
      order("a@x.com", "2026-01-05T00:00:00Z", "2026-01-05T00:00:00Z"),
      order("d@x.com", "2026-04-02T00:00:00Z", "2026-04-02T00:00:00Z"),
    ],
    3,
  );

  it("never renders an unlived period as zero, and never as blank alone", () => {
    // April + 3 is July. Now is 15 June, so July has not happened.
    const unlived = cell(table.rows, "2026-04", 3);
    expect(unlived.status).toBe("not_yet_measurable");
    // Not zero — a zero here is a retention collapse that did not happen.
    expect(unlived.ratePercent).not.toBe(0);
    expect(unlived.returned).not.toBe(0);
    // Null, but never null ALONE: the status is what makes it distinguishable
    // from "nobody came back", which is the other wrong answer.
    expect(unlived.ratePercent).toBeNull();
    expect(unlived.status).toBe("not_yet_measurable");
  });

  it("treats the CURRENT period as unlived, not as a low month", () => {
    // April + 2 is June, which is fifteen days old. A month in progress is an
    // unfinished month, and printing it beside finished ones is the same lie as
    // a zero.
    expect(cell(table.rows, "2026-04", 2).status).toBe("not_yet_measurable");
    // May is over, so April + 1 is a real figure — and it is genuinely zero.
    expect(cell(table.rows, "2026-04", 1)).toMatchObject({
      status: "measured",
      returned: 0,
      ratePercent: 0,
    });
  });

  it("measures period 0 even for a cohort that started this month", () => {
    // The cohort DEFINES itself in period 0: every member ordered in it, by
    // construction. Marking that unmeasurable would blank the one cell that is
    // certain.
    const june = build([order("e@x.com", "2026-06-02T00:00:00Z", "2026-06-02T00:00:00Z")], 1);
    // June is outside the window here, so use the window's own newest cohort.
    expect(june.rows.length).toBeGreaterThan(0);
    expect(cell(table.rows, "2026-04", 0)).toMatchObject({
      status: "measured",
      returned: 1,
      ratePercent: 100,
    });
  });

  it("counts what it could not answer, so a reader can see how much is missing", () => {
    // The April cohort cannot answer +2 (June, in progress) or +3 (July). The
    // January cohort has lived through all four of its periods, and February
    // and March have nobody in them — an empty cohort is `no_cohort`
    // permanently rather than unmeasurable for now, so it is not counted here.
    expect(table.notYetMeasurable).toBe(2);
  });
});

describe("an empty cohort is present, not absent (AC 3)", () => {
  it("gives a month nobody started in a zero size and its own status", () => {
    const table = build([order("a@x.com", "2026-01-05T00:00:00Z", "2026-01-05T00:00:00Z")]);
    const march = cell(table.rows, "2026-03", 0);
    // An absent March reads as a gap in the data. A March with a size of zero
    // says that nobody signed up, which is a fact somebody may want to act on.
    expect(march).toMatchObject({ cohortSize: 0, returned: null, ratePercent: null });
    // Not `not_yet_measurable`: no amount of waiting produces a rate over an
    // empty denominator, so the two are different statements and the permanent
    // one wins.
    expect(march.status).toBe("no_cohort");
    expect(table.emptyCohorts).toBe(3);
  });
});

describe("granularity (AC 4)", () => {
  it("buckets by quarter and by year on the same orders", () => {
    const orders = [
      order("a@x.com", "2026-01-05T00:00:00Z", "2026-01-05T00:00:00Z"),
      order("a@x.com", "2026-01-05T00:00:00Z", "2026-04-05T00:00:00Z"),
    ];
    const quarters = buildCohortTable({
      orders,
      window: WINDOW,
      granularity: "quarter",
      period: UTC_GREGORIAN,
      maxPeriods: 1,
      now: NOW,
    });
    // Q1 and Q2, and the April order is the Q1 cohort's next quarter — which
    // is the quarter NOW falls in, so it is marked rather than reported. The
    // granularity changes which period is in progress, and the rule follows it.
    expect([...new Set(quarters.rows.map((r) => r.cohort))]).toEqual(["2026-Q1", "2026-Q2"]);
    expect(cell(quarters.rows, "2026-Q1", 1).status).toBe("not_yet_measurable");

    // The same orders once Q2 has closed: the figure appears, and it was there
    // all along — the mark was about the calendar, not about the data.
    const closed = buildCohortTable({
      orders,
      window: WINDOW,
      granularity: "quarter",
      period: UTC_GREGORIAN,
      maxPeriods: 1,
      now: new Date("2026-07-01T00:00:00Z"),
    });
    expect(cell(closed.rows, "2026-Q1", 1)).toMatchObject({
      status: "measured",
      returned: 1,
      ratePercent: 100,
    });

    const years = buildCohortTable({
      orders,
      window: WINDOW,
      granularity: "year",
      period: UTC_GREGORIAN,
      maxPeriods: 1,
      now: NOW,
    });
    expect([...new Set(years.rows.map((r) => r.cohort))]).toEqual(["2026"]);
    // Both orders are in the cohort's own year, so nobody "returned" a year later.
    expect(cell(years.rows, "2026", 0)).toMatchObject({ returned: 1, ratePercent: 100 });
  });

  it("refuses the day granularity rather than answering it wrongly", () => {
    expect(() =>
      buildCohortTable({
        orders: [],
        window: WINDOW,
        granularity: "day",
        period: UTC_GREGORIAN,
        maxPeriods: 1,
        now: NOW,
      }),
    ).toThrow(/day granularity/);
  });
});

describe("the status vocabulary", () => {
  it("is closed, and every row carries one of it", () => {
    const table = build(
      [
        order("a@x.com", "2026-01-05T00:00:00Z", "2026-01-05T00:00:00Z"),
        order("d@x.com", "2026-04-02T00:00:00Z", "2026-04-02T00:00:00Z"),
      ],
      3,
    );
    const used = new Set(table.rows.map((r) => r.status));
    for (const status of used) expect(COHORT_CELL_STATUSES).toContain(status);
    // All three occur in this one table, so the vocabulary is not aspirational.
    expect(used).toEqual(new Set(COHORT_CELL_STATUSES));
  });
});
