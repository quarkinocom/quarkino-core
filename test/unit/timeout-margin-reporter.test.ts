import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { TestCase, Vitest } from "vitest/node";
import {
  TIMEOUT_MARGIN,
  TimeoutMarginReporter,
  formatReport,
  nearTimeout,
  type MeasuredCase,
} from "../setup/timeout-margin-reporter.js";

/**
 * The report of the cases near their timeout (#1305).
 *
 * Scenario-first:
 *   TM1. a case is listed against ITS OWN timeout, not the global one: a case
 *        budgeted at 60 s that takes 20 s is not near, one at 15 s taking 12 s
 *        is.
 *   TM2. the margin is inclusive, and a case that ran out (100% or more) is
 *        listed first.
 *   TM3. the reporter reads the timeout the runner resolved, falls back to the
 *        config's only when a case carries none, and ignores what did not run.
 *   TM4. the first line always counts what was measured, so "none near" and
 *        "saw nothing" read differently; each case carries both figures.
 */

const ROOT = "/repo";

const measured = (overrides: Partial<MeasuredCase>): MeasuredCase => ({
  file: "test/a.test.ts",
  name: "a case",
  state: "passed",
  durationMs: 1_000,
  timeoutMs: 15_000,
  ...overrides,
});

/** The parts of a `TestCase` the reporter reads, and nothing else. */
function testCase(input: {
  name: string;
  state: "passed" | "failed" | "skipped" | "pending";
  durationMs?: number;
  timeout?: number;
}): TestCase {
  return {
    fullName: input.name,
    module: { moduleId: `${ROOT}/test/unit/some.test.ts` },
    options: { timeout: input.timeout },
    result: () => ({ state: input.state }),
    diagnostic: () => (input.durationMs === undefined ? undefined : { duration: input.durationMs }),
  } as unknown as TestCase;
}

const vitest = { config: { root: ROOT, testTimeout: 15_000 } } as unknown as Vitest;

describe("the cases near their timeout (#1305)", () => {
  it("TM1 measures a case against its own timeout", () => {
    const near = nearTimeout([
      measured({ name: "budgeted", durationMs: 20_000, timeoutMs: 60_000 }),
      measured({ name: "default", durationMs: 12_000, timeoutMs: 15_000 }),
    ]);
    expect(near.map((c) => c.name)).toEqual(["default"]);
    expect(near[0]!.ratio).toBeCloseTo(0.8);
  });

  it("TM2 lists at the margin, and the closest to its limit first", () => {
    const near = nearTimeout([
      measured({ name: "just under", durationMs: 8_999 }),
      measured({ name: "at the margin", durationMs: TIMEOUT_MARGIN * 15_000 }),
      measured({ name: "ran out", state: "failed", durationMs: 15_004 }),
      measured({ name: "close", durationMs: 13_000 }),
    ]);
    expect(near.map((c) => c.name)).toEqual(["ran out", "close", "at the margin"]);
  });

  it("TM3 reads the resolved timeout, and only the cases that ran", () => {
    const lines: string[] = [];
    const path = join(mkdtempSync(join(tmpdir(), "timeout-margin-")), "report.json");
    const reporter = new TimeoutMarginReporter({ path, write: (line) => lines.push(line) });
    reporter.onInit(vitest);
    reporter.onTestRunStart();
    reporter.onTestCaseResult(
      testCase({ name: "own budget", state: "passed", durationMs: 40_000, timeout: 60_000 }),
    );
    reporter.onTestCaseResult(
      testCase({ name: "no timeout recorded", state: "passed", durationMs: 12_000 }),
    );
    reporter.onTestCaseResult(
      testCase({ name: "fast", state: "passed", durationMs: 100, timeout: 15_000 }),
    );
    reporter.onTestCaseResult(
      testCase({ name: "skipped", state: "skipped", durationMs: 0, timeout: 15_000 }),
    );
    reporter.onTestCaseResult(
      testCase({ name: "still running", state: "pending", timeout: 15_000 }),
    );
    reporter.onTestRunEnd();

    const report = JSON.parse(readFileSync(path, "utf8")) as {
      margin: number;
      measured: number;
      cases: (MeasuredCase & { ratio: number })[];
    };
    expect(report.measured).toBe(3);
    expect(report.cases.map((c) => [c.name, c.timeoutMs, c.file])).toEqual([
      ["no timeout recorded", 15_000, "test/unit/some.test.ts"],
      ["own budget", 60_000, "test/unit/some.test.ts"],
    ]);
    expect(lines[0]).toBe("timeout margin: 3 case(s) measured, 2 at or above 60% of their timeout");
  });

  it("TM4 says what it measured when nothing is near, and prints each case with both figures", () => {
    expect(formatReport([], 1234)).toEqual([
      "timeout margin: 1234 case(s) measured, 0 at or above 60% of their timeout",
    ]);
    const near = nearTimeout([
      measured({ file: "test/x.test.ts", name: "s > slow", durationMs: 12_345 }),
      measured({ file: "test/y.test.ts", name: "gone", state: "failed", durationMs: 15_020 }),
    ]);
    expect(formatReport(near, 2).slice(1)).toEqual([
      "  100%  15.0 s of 15.0 s  test/y.test.ts > gone  (failed)",
      "   82%  12.3 s of 15.0 s  test/x.test.ts > s > slow",
    ]);
  });
});
