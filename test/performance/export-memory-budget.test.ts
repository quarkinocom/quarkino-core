import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * The export engine's memory budget (M42 T42.1b AC1, AC6).
 *
 * ## The failure this exists to catch is a real one, not a hypothetical
 *
 * The Quark precedent's `ExporterAbstract` implemented `FromCollection` and
 * cached `getData()` whole, then called `collection()->count()` after writing
 * the file. #85 predicted that exact failure — "a naive implementation that
 * materialises the result set will work in development and fail on the first
 * real dataset" — and the precedent had already made it. So this milestone
 * does not assert flat memory, it measures it, at two row counts far enough
 * apart that materialising cannot hide between them.
 *
 * ## Two assertions, and the first one is the important one
 *
 * `peakRowsHeld` is EXACT and machine-independent: the engine holds one page,
 * so the high-water mark is the batch size whether the export is five thousand
 * rows or five million. A number that does not move is a stronger statement
 * than a megabyte figure, and it cannot be made to pass by a fast machine.
 *
 * `peakRetainedBytes` is the corroboration — the heap after a forced
 * collection, sampled during the run. It is a RATIO rather than a ceiling: an
 * absolute limit passes on a big box and fails on a small one and says nothing
 * either way, whereas forty times the rows producing the same retained heap is
 * the property itself.
 *
 * ## Measured numbers, taken while writing this (and the sabotage that
 * validated them)
 *
 *                     peakRowsHeld    peakRetainedBytes
 *   clean      5 000           500              8.83 MB
 *   clean    200 000           500              8.99 MB      ratio 1.02x
 *   sabotaged    5 000       5 000             10.10 MB
 *   sabotaged  200 000     200 000             80.28 MB      ratio 7.94x
 *
 * The sabotage was the precedent's own bug, reintroduced: push every page into
 * an array instead of letting it go. Both assertions below fail against it, and
 * the thresholds are set between the two columns rather than at the edge of the
 * clean one, so an ordinarily busy machine does not fail a correct engine.
 *
 * ## The two JSON writers, measured the same way (M57 T57.6)
 *
 *                     peakRowsHeld    peakRetainedBytes
 *   jsonl      5 000           500             13.39 MB
 *   jsonl    200 000           500             13.47 MB      ratio 1.01x
 *   json       5 000           500             13.40 MB
 *   json     200 000           500             13.40 MB      ratio 1.00x
 *
 * The array writer is the one worth measuring rather than reasoning about: the
 * obvious implementation of "export as JSON" is `JSON.stringify(rows)`, which
 * is the precedent's cached `collection()` wearing a different hat, and it
 * would pass every correctness assertion this milestone writes.
 */

const SMALL_ROWS = 5_000;
const LARGE_ROWS = 200_000;
const BATCH_SIZE = 500;

/**
 * How much the retained heap may grow across a 40x increase in rows.
 *
 * 1.02x measured, 7.94x when accumulating. Two is comfortably clear of the
 * first and nowhere near the second, so this catches the regression without
 * failing on a machine running two other suites.
 */
const MAX_RETAINED_GROWTH = 2;

interface Measurement {
  rows: number;
  rowCount: number;
  peakRowsHeld: number;
  peakRetainedBytes: number;
  elapsedMs: number;
}

/**
 * Run the export alone, in its own process, with `--expose-gc`.
 *
 * Measuring inside Vitest would measure Vitest: its module graph, reporters and
 * snapshots are larger than the thing under test, which would bury a real
 * regression in noise and make a green run mean nothing.
 */
function measure(rows: number, format: "csv" | "xlsx" | "jsonl" | "json"): Measurement {
  const script = join(import.meta.dirname, "../../scripts/perf/export-memory.ts");
  const output = execFileSync("npx", ["tsx", script, String(rows), format], {
    encoding: "utf8",
    env: { ...process.env, NODE_OPTIONS: "--expose-gc" },
    maxBuffer: 1 << 20,
  });
  return JSON.parse(output.trim().split("\n").at(-1)!) as Measurement;
}

describe("the export engine holds one page, whatever the row count", () => {
  /**
   * Four measurements, taken once.
   *
   * Each one is a process spawn plus a real export, so measuring per assertion
   * would quadruple the cost of this file for no extra evidence — and this
   * suite already shares a machine with two other lanes.
   */
  const measured: Record<string, Measurement> = {};

  beforeAll(() => {
    measured.csvSmall = measure(SMALL_ROWS, "csv");
    measured.csvLarge = measure(LARGE_ROWS, "csv");
    measured.xlsxSmall = measure(SMALL_ROWS, "xlsx");
    measured.xlsxLarge = measure(LARGE_ROWS, "xlsx");
    // T57.6 AC9 and AC10. The JSON array is the one worth measuring rather
    // than reasoning about: the obvious implementation of "export as JSON" is
    // `JSON.stringify(rows)`, which is the precedent's cached `collection()`
    // in a new costume, and it would pass every correctness test in this
    // milestone.
    measured.jsonlSmall = measure(SMALL_ROWS, "jsonl");
    measured.jsonlLarge = measure(LARGE_ROWS, "jsonl");
    measured.jsonSmall = measure(SMALL_ROWS, "json");
    measured.jsonLarge = measure(LARGE_ROWS, "json");
  }, 480_000);

  it("writes every row it was asked for", () => {
    expect(measured.csvSmall!.rowCount).toBe(SMALL_ROWS);
    expect(measured.csvLarge!.rowCount).toBe(LARGE_ROWS);
    expect(measured.xlsxLarge!.rowCount).toBe(LARGE_ROWS);
    expect(measured.jsonlLarge!.rowCount).toBe(LARGE_ROWS);
    expect(measured.jsonLarge!.rowCount).toBe(LARGE_ROWS);
  });

  it.each([
    "csvSmall",
    "csvLarge",
    "xlsxSmall",
    "xlsxLarge",
    "jsonlSmall",
    "jsonlLarge",
    "jsonSmall",
    "jsonLarge",
  ])("holds exactly the batch size for %s — the structural assertion (AC6)", (key) => {
    // Exact, not bounded, and machine-independent. The engine holds one page
    // and lets it go, so the high-water mark IS the batch size — the same
    // number for an export forty times the size.
    expect(measured[key]!.peakRowsHeld).toBe(BATCH_SIZE);
  });

  it.each([
    ["CSV", "csvSmall", "csvLarge"],
    // XLSX is the harder half and the reason this milestone writes its own
    // writer: most spreadsheet libraries build the workbook in memory, so an
    // assertion covering only CSV would leave the expensive half unmeasured.
    ["XLSX", "xlsxSmall", "xlsxLarge"],
    ["JSONL", "jsonlSmall", "jsonlLarge"],
    // The array writer streams `[`, then the rows, then `]`. If it ever
    // assembles the document first, this is the assertion that says so.
    ["JSON", "jsonSmall", "jsonLarge"],
  ])("keeps the retained heap flat for %s across 40x the rows (AC1)", (_label, small, large) => {
    const growth = measured[large]!.peakRetainedBytes / measured[small]!.peakRetainedBytes;
    expect(
      growth,
      `retained heap grew ${growth.toFixed(2)}x for 40x the rows ` +
        `(${measured[small]!.peakRetainedBytes} -> ${measured[large]!.peakRetainedBytes} bytes). ` +
        "The engine is accumulating rows rather than streaming them.",
    ).toBeLessThan(MAX_RETAINED_GROWTH);
  });
});
