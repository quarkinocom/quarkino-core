import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { Reporter, TestCase, Vitest } from "vitest/node";

/**
 * The tests that finish within a margin of their timeout (#1305).
 *
 * The runner is four to five times slower than a dev box: cases that take 2
 * to 3 s locally took 12 to 15 s there (pipeline 7787) against a 15 s
 * `testTimeout`. Four pipelines in one week failed on nothing but such cases,
 * each found by a red pipeline and budgeted one at a time. This lists them
 * while they still pass: every case whose duration reached
 * {@link TIMEOUT_MARGIN} of its own timeout, with both figures, at the end of
 * the run's output and in {@link TIMEOUT_REPORT}.
 *
 * ## Why a reporter
 *
 * Vitest's JSON output gives each case its duration and not its timeout, so a
 * post-step over it would compare every case with the global 15 s and miss
 * the cases budgeted with their own (`it(name, fn, 60_000)`), whose budget is
 * the one most likely to be thin. A reporter reads `testCase.options.timeout`,
 * which the runner resolves at collection (`options.timeout ??
 * config.testTimeout`) and enforces. Vitest's own `slowTestThreshold`, like
 * Jest's, is one absolute number for every case, which is the wrong question
 * for a suite whose cases have different budgets.
 *
 * ## What the duration covers
 *
 * `diagnostic().duration` runs from before the case's `beforeEach` hooks to
 * after its `afterEach` hooks, while the timeout bounds the case's own body.
 * So the ratio is an upper bound: a case can be listed because its hooks are
 * heavy, never left out because they are.
 *
 * Reporting only, for now: the run's result does not depend on it. Once the
 * list is empty on a quiet runner, the next step is to fail above the margin,
 * so a new near-limit case is budgeted in the merge request that adds it.
 */

/** A case is listed once its duration reaches this share of its timeout. */
export const TIMEOUT_MARGIN = 0.6;

/**
 * Where the list is written. CI points it at the job's directory and keeps it
 * as an artifact; locally it goes beside the attribution log.
 */
export const TIMEOUT_REPORT =
  process.env.TEST_TIMEOUT_REPORT ??
  join(process.cwd(), "node_modules", ".cache", "vitest-timeout-margin.json");

export interface MeasuredCase {
  /** Repo-relative, as a reader would open it. */
  file: string;
  /** The suites and the case, `>`-separated. */
  name: string;
  state: "passed" | "failed";
  durationMs: number;
  timeoutMs: number;
}

export interface NearCase extends MeasuredCase {
  /** `durationMs / timeoutMs`; 1 or more is a case that ran out. */
  ratio: number;
}

/** Every case at or above the margin, the closest to its limit first. */
export function nearTimeout(
  cases: readonly MeasuredCase[],
  margin: number = TIMEOUT_MARGIN,
): NearCase[] {
  return cases
    .filter((c) => c.timeoutMs > 0 && c.durationMs >= margin * c.timeoutMs)
    .map((c) => ({ ...c, ratio: c.durationMs / c.timeoutMs }))
    .sort((a, b) => b.ratio - a.ratio || a.file.localeCompare(b.file));
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

/**
 * The block printed at the end of the run. The first line always says how
 * many cases were measured, so an empty list reads as "none near", not as a
 * reporter that saw nothing.
 */
export function formatReport(
  near: readonly NearCase[],
  measured: number,
  margin: number = TIMEOUT_MARGIN,
): string[] {
  const head =
    `timeout margin: ${measured} case(s) measured, ${near.length} at or above ` +
    `${Math.round(margin * 100)}% of their timeout`;
  return [
    head,
    ...near.map(
      (c) =>
        `  ${`${Math.round(c.ratio * 100)}%`.padStart(4)}  ${seconds(c.durationMs)} of ` +
        `${seconds(c.timeoutMs)}  ${c.file} > ${c.name}${c.state === "failed" ? "  (failed)" : ""}`,
    ),
  ];
}

export class TimeoutMarginReporter implements Reporter {
  private readonly cases: MeasuredCase[] = [];
  private root = process.cwd();
  /** Vitest's own default, until the resolved config says otherwise. */
  private defaultTimeout = 5_000;

  constructor(private readonly options: { path?: string; write?: (line: string) => void } = {}) {}

  onInit(vitest: Vitest): void {
    this.root = vitest.config.root;
    this.defaultTimeout = vitest.config.testTimeout;
  }

  onTestRunStart(): void {
    this.cases.length = 0;
  }

  onTestCaseResult(testCase: TestCase): void {
    const result = testCase.result();
    if (result.state !== "passed" && result.state !== "failed") return;
    const diagnostic = testCase.diagnostic();
    if (!diagnostic) return;
    this.cases.push({
      file: relative(this.root, testCase.module.moduleId),
      name: testCase.fullName,
      state: result.state,
      durationMs: Math.round(diagnostic.duration),
      timeoutMs: testCase.options.timeout ?? this.defaultTimeout,
    });
  }

  onTestRunEnd(): void {
    const near = nearTimeout(this.cases);
    const path = this.options.path ?? TIMEOUT_REPORT;
    const write = this.options.write ?? ((line: string) => process.stdout.write(`${line}\n`));
    for (const line of formatReport(near, this.cases.length)) write(line);
    // Best-effort, like the attribution log: a report that can fail a run is
    // a report that gets deleted the first time it does.
    try {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(
        path,
        `${JSON.stringify({ margin: TIMEOUT_MARGIN, measured: this.cases.length, cases: near }, null, 2)}\n`,
      );
    } catch {
      write(`timeout margin: could not write ${path}`);
    }
  }
}
