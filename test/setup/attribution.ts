import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Who ran what, and when (#761 AC 3).
 *
 * The suite has failed twice with tests that pass in isolation, and both times
 * the question that could not be answered was the simplest one: **which worker
 * ran the file that failed, and what else was running in that worker's database
 * at the same moment?** Vitest's output names the file and the assertion; it
 * says nothing about the process, the slot, or the database behind them.
 *
 * So every worker appends one line when a test file starts and one when it
 * finishes. That is enough to answer both questions after the fact, and — more
 * usefully — enough to PROVE the collision this exists to look for: two
 * different PIDs holding one slot with overlapping windows is not a theory
 * about what might have happened, it is a record of what did.
 *
 * Append-only and best-effort by design. A logger that can fail a test run is a
 * logger that gets deleted the first time it does.
 */

/** Where the run's lines are collected. One file, appended by every worker. */
export const ATTRIBUTION_LOG =
  process.env.TEST_ATTRIBUTION_LOG ??
  join(process.cwd(), "node_modules", ".cache", "vitest-attribution.jsonl");

export interface AttributionLine {
  /** `start` when the file began, `end` when it finished. */
  event: "start" | "end";
  /** The worker slot — the thing a shared database would show as duplicated. */
  slot: number;
  /** The OS process. Two PIDs on one slot at one time IS the collision. */
  pid: number;
  /** Which database this worker was pointed at, so a mismatch is visible. */
  database: string;
  /** Redis logical DB, for the same reason. */
  redis: string;
  file: string;
  at: string;
}

/**
 * Empty the log so a report describes ONE run.
 *
 * Called from `global-setup`, which is the only code that runs exactly once per
 * run. Best-effort like the writer: losing the log costs a diagnosis, and
 * failing the run over it costs the run.
 */
export function truncateAttributionLog(): void {
  try {
    mkdirSync(dirname(ATTRIBUTION_LOG), { recursive: true });
    writeFileSync(ATTRIBUTION_LOG, "");
  } catch {
    // Best-effort: never fail a run over bookkeeping.
  }
}

export function record(line: Omit<AttributionLine, "at">): void {
  try {
    mkdirSync(dirname(ATTRIBUTION_LOG), { recursive: true });
    appendFileSync(
      ATTRIBUTION_LOG,
      `${JSON.stringify({ ...line, at: new Date().toISOString() })}\n`,
    );
  } catch {
    // Best-effort: never fail a run over bookkeeping.
  }
}

/** The database name from a connection URL, or the raw value when it is not one. */
export function databaseNameOf(url: string | undefined): string {
  if (!url) return "(unset)";
  try {
    return new URL(url).pathname.slice(1) || "(none)";
  } catch {
    return "(unparseable)";
  }
}
