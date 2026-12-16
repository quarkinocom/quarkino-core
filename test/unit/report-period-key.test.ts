import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  REPORT_PERIOD_TARGET,
  parseReportPeriodKey,
  reportPeriodKey,
} from "../../src/services/reports/annotations.js";

/**
 * The report-period key (M59 T59.4, #402 — AC 7).
 *
 * This file exists for one acceptance criterion, and it is the one whose
 * failure is silent. A period key composed in two places will eventually
 * disagree — a granularity spelled differently, a bound computed inclusively on
 * one side, an organisation segment one of them forgot — and the note is then
 * written SUCCESSFULLY against a period nobody reads. Nothing reports it,
 * because nothing failed.
 *
 * So there are two kinds of case here: the arithmetic ones, which pin the
 * boundary behaviour an off-by-one would break, and the structural one, which
 * pins that there is only ever one composer to get wrong.
 */

const SRC = new URL("../../src", import.meta.url).pathname;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return full.endsWith(".ts") ? [full] : [];
  });
}

describe("the report period key", () => {
  const march = {
    reportKey: "commerce.best_sellers",
    organizationScope: "org_1",
    granularity: "month" as const,
    periodStart: "2026-03-01",
    periodEnd: "2026-03-31",
  };

  it("round-trips every part it composes", () => {
    expect(parseReportPeriodKey(reportPeriodKey(march))).toEqual({
      reportKey: "commerce.best_sellers",
      organizationScope: "org_1",
      granularity: "month",
      periodStart: "2026-03-01",
      periodEnd: "2026-03-31",
    });
  });

  it("gives adjacent periods different keys", () => {
    // The case the task's own risk note names: February ends the day before
    // March begins, and an off-by-one in either bound attaches the note to the
    // neighbouring month — where it reads as a plausible explanation of the
    // wrong number.
    const february = { ...march, periodStart: "2026-02-01", periodEnd: "2026-02-28" };
    expect(reportPeriodKey(february)).not.toBe(reportPeriodKey(march));
    expect(parseReportPeriodKey(reportPeriodKey(february))?.periodEnd).toBe("2026-02-28");
  });

  it("separates the same period of two organisations, and of two reports", () => {
    expect(reportPeriodKey({ ...march, organizationScope: "org_2" })).not.toBe(
      reportPeriodKey(march),
    );
    expect(reportPeriodKey({ ...march, reportKey: "commerce.sales_by_period" })).not.toBe(
      reportPeriodKey(march),
    );
  });

  it("separates a month from a day that shares its bounds", () => {
    // `day` on 2026-03-01 and a month starting there are the same first day and
    // a different period. Dropping the granularity segment collapses them.
    expect(reportPeriodKey({ ...march, granularity: "day", periodEnd: "2026-03-01" })).not.toBe(
      reportPeriodKey({ ...march, periodEnd: "2026-03-01" }),
    );
  });

  it("refuses to parse anything that is not one of ours", () => {
    expect(parseReportPeriodKey("order:123")).toBeNull();
    expect(parseReportPeriodKey("commerce.best_sellers|org_1|month|2026-03-01")).toBeNull();
    expect(parseReportPeriodKey("a|b|c|d|e|f")).toBeNull();
  });

  it("is composed in exactly one module (AC 7)", () => {
    // The structural half. Any second place that built or queried these rows
    // would need the target type to do it, so the target type is the thing to
    // count — and counting it catches the copy BEFORE the two spellings drift,
    // which is the only moment at which the drift is cheap to fix.
    const owners = sourceFiles(SRC).filter((file) =>
      readFileSync(file, "utf8").includes(`"${REPORT_PERIOD_TARGET}"`),
    );
    expect(owners.map((f) => f.slice(SRC.length + 1))).toEqual(["services/reports/annotations.ts"]);
  });
});
