import { civilDate, type Granularity, type PeriodOptions } from "./period.js";
import type { CohortOrderRow } from "../../repositories/reports/people-report.repository.js";
import type { ReportRow } from "./types.js";

/**
 * The retention triangle (M59 T59.5, #401).
 *
 * ## What the whole task is about
 *
 * Not the arithmetic — a rate over a cohort's own size is a division. It is the
 * **incomplete final diagonal**: the March cohort has no month-6 figure in
 * April, because April has not happened. Render that as `0` and the table shows
 * a retention collapse that did not happen; render it as blank and it is
 * indistinguishable from "nobody came back". **Both are wrong answers with
 * confident shapes**, which is the worst kind — they survive review because
 * they look like data.
 *
 * So every cell carries a `status`, and it is part of the ROW SHAPE rather than
 * a rendering concern (D59.3). Once a `0` reaches the row, every consumer —
 * the export, the chart, a schedule's anomaly band — carries the lie forward,
 * and no amount of care in a panel recovers it.
 *
 * ## Why the assembly is here and not in SQL
 *
 * The reports honour a calendar. Farvardin is not `date_trunc('month')`, so a
 * SQL-side triangle is right in Gregorian and quietly misattributed in Persian.
 * The database finds the cohort and its orders; the calendar decides which
 * bucket each one falls in.
 */

/** What a cell's figure means. Pinned, because a consumer switches on it. */
export const COHORT_CELL_STATUSES = ["measured", "not_yet_measurable", "no_cohort"] as const;
export type CohortCellStatus = (typeof COHORT_CELL_STATUSES)[number];

/**
 * A period as a single sortable integer, so "how many periods later" is a
 * subtraction rather than a calendar walk.
 *
 * Only the granularities the report offers are here: retention by DAY is not a
 * question anybody asks of a shop, and the day case is the one that needs civil
 * arithmetic across two calendars to answer.
 */
function periodIndex(at: Date, granularity: Granularity, options: PeriodOptions): number {
  const { year, month } = civilDate(at, options);
  switch (granularity) {
    case "year":
      return year;
    case "quarter":
      return year * 4 + Math.floor((month - 1) / 3);
    case "month":
      return year * 12 + (month - 1);
    case "day":
      throw new Error("Cohort retention is not defined at day granularity");
  }
}

/** The index read back as the same stamp `periodKey` would have produced. */
function indexToKey(index: number, granularity: Granularity): string {
  switch (granularity) {
    case "year":
      return String(index).padStart(4, "0");
    case "quarter":
      return `${String(Math.floor(index / 4)).padStart(4, "0")}-Q${(index % 4) + 1}`;
    case "month":
      return `${String(Math.floor(index / 12)).padStart(4, "0")}-${String((index % 12) + 1).padStart(2, "0")}`;
    case "day":
      throw new Error("Cohort retention is not defined at day granularity");
  }
}

export interface CohortInput {
  orders: CohortOrderRow[];
  window: { from: Date; to: Date };
  granularity: Granularity;
  period: PeriodOptions;
  /** How many periods across the table runs, beside period 0. */
  maxPeriods: number;
  /** Injected, never read: whether a period has elapsed is a function of it. */
  now: Date;
}

export interface CohortOutput {
  rows: ReportRow[];
  cohorts: number;
  /** Cohort periods in the window that no customer started in (AC 3). */
  emptyCohorts: number;
  /** Cells the table cannot answer yet — the diagonal, counted (AC 2). */
  notYetMeasurable: number;
}

/**
 * Assemble the triangle.
 *
 * The table is RECTANGULAR: every cohort gets every period column, and the ones
 * it has not lived through are marked. A ragged table would hide the same fact
 * by omission — a reader cannot tell a missing cell from a cell nobody
 * computed, and the export would have rows of different widths.
 */
export function buildCohortTable(input: CohortInput): CohortOutput {
  const index = (at: Date): number => periodIndex(at, input.granularity, input.period);

  const firstCohort = index(input.window.from);
  const lastCohort = index(input.window.to);
  const nowIndex = index(input.now);

  /** cohort index → the customers who started in it. */
  const members = new Map<number, Set<string>>();
  /** `cohort:periodsSince` → the customers of that cohort who ordered then. */
  const active = new Map<string, Set<string>>();

  for (const order of input.orders) {
    const cohort = index(order.firstAt);
    if (cohort < firstCohort || cohort > lastCohort) continue;
    let member = members.get(cohort);
    if (!member) members.set(cohort, (member = new Set()));
    member.add(order.email);

    const since = index(order.paidAt) - cohort;
    if (since < 0 || since > input.maxPeriods) continue;
    const cell = `${cohort}:${since}`;
    let seen = active.get(cell);
    if (!seen) active.set(cell, (seen = new Set()));
    seen.add(order.email);
  }

  const rows: ReportRow[] = [];
  let emptyCohorts = 0;
  let notYetMeasurable = 0;

  for (let cohort = firstCohort; cohort <= lastCohort; cohort += 1) {
    const size = members.get(cohort)?.size ?? 0;
    // AC 3 — the empty month is PRESENT with a zero size. Absent, it reads as a
    // gap in the data, and a reader cannot tell "nobody signed up in August"
    // from "August did not load".
    if (size === 0) emptyCohorts += 1;

    for (let since = 0; since <= input.maxPeriods; since += 1) {
      // Period 0 is the cohort defining itself — every member ordered in it, by
      // construction — so it is measured the moment the cohort exists, even for
      // a cohort that started this month.
      //
      // Every other period is measurable only once it is ENTIRELY past. The
      // current period is deliberately on the wrong side of that line: a month
      // three days old is not a low retention month, it is an unfinished one,
      // and reporting it beside finished months is the same lie as a zero.
      const elapsed = since === 0 || cohort + since < nowIndex;
      const status: CohortCellStatus =
        size === 0 ? "no_cohort" : elapsed ? "measured" : "not_yet_measurable";
      if (status === "not_yet_measurable") notYetMeasurable += 1;

      const returned = active.get(`${cohort}:${since}`)?.size ?? 0;
      rows.push({
        cohort: indexToKey(cohort, input.granularity),
        cohortSize: size,
        periodsSince: since,
        // Null, and never 0, for anything not measured — with `status` beside
        // it saying which of the two reasons it is. The pair is the whole
        // point: a null alone is the blank D59.3 refuses.
        returned: status === "measured" ? returned : null,
        ratePercent: status === "measured" ? Math.round((returned / size) * 1000) / 10 : null,
        status,
      });
    }
  }

  return { rows, cohorts: lastCohort - firstCohort + 1, emptyCohorts, notYetMeasurable };
}
