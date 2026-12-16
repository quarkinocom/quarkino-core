import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildExportFile, DEFAULT_BATCH_SIZE } from "../../src/services/export/build-file.js";
import type {
  ExportColumn,
  ExportFormat,
  ExportRunContext,
} from "../../src/services/export/types.js";
import type { SpreadsheetCell } from "../../src/lib/spreadsheet/index.js";

/**
 * The flat-memory harness for the export engine (M42 T42.1b AC1).
 *
 * ## Why this is a separate process and not a vitest assertion
 *
 * A heap reading taken inside the test runner measures the test runner. Vitest
 * holds module graphs, snapshots and its own reporters, and their noise is
 * larger than the thing being measured — which would make a real regression
 * invisible and a green run meaningless. So the export runs alone, in a
 * process with `--expose-gc`, and prints one line of JSON.
 *
 * ## What is measured, and what is deliberately not
 *
 * The ENGINE, driven by a synthetic paged source — not Postgres. That is the
 * honest boundary: whether a definition's own query is a keyset read or a
 * materialising one is the definition's property, asserted per definition by
 * query count. What this proves is that the thing between the query and the
 * file never accumulates, which is exactly what the Quark precedent got wrong:
 * `ExporterAbstract` cached the whole result set and worked fine until the
 * first real dataset.
 *
 * ## The assertion is the RATIO, not the number
 *
 * An absolute megabyte ceiling passes on a big machine and fails on a small
 * one, and says nothing either way. Two very different row counts producing
 * the SAME retained heap is the property; the number itself is a machine's
 * business.
 *
 * ## Why the sample is taken AFTER a collection, and why that was not obvious
 *
 * The first version of this harness reported the raw heap high-water mark and
 * the heap after the run. Sabotaging the engine — pushing every page into an
 * array, which is precisely the precedent's cached `collection()` — showed both
 * were the wrong measure. The post-run figure did not move AT ALL (8.22 MB
 * either way), because by then the array was collectable; the accumulation had
 * happened and left no trace. The raw high-water mark did move, but it also
 * moves for a correct run, because it counts garbage V8 has not got round to
 * yet: 11.5 MB to 28 MB clean over the same range.
 *
 * What separates retention from garbage is a COLLECTION. So the heap is
 * sampled after an explicit `gc()` at intervals during the run, and that figure
 * is flat for a streaming engine and climbs for an accumulating one. The
 * sabotage numbers are in the commit that added this file.
 *
 * Usage: `tsx scripts/perf/export-memory.ts <rows> [csv|xlsx]`
 */

const rows = Number(process.argv[2] ?? 1000);
const format = (process.argv[3] ?? "csv") as ExportFormat;

const COLUMNS: ExportColumn[] = [
  { key: "id", label: "Id", type: "text", computed: "the synthetic row's index" },
  { key: "name", label: "Name", type: "text", computed: "filler" },
  { key: "amount", label: "Amount", type: "integer", computed: "filler" },
  { key: "note", label: "Note", type: "text", computed: "filler" },
];

/**
 * A row wide enough that accumulating them would be obvious.
 *
 * Roughly 200 bytes each, so a hundred thousand retained rows is ~20 MB —
 * far outside any plausible measurement noise, which is what makes the ratio
 * assertion able to tell "held one page" from "held everything".
 */
function syntheticRow(index: number): Record<string, SpreadsheetCell> {
  return {
    id: `row-${index}`,
    name: `Customer number ${index} of the synthetic set`,
    amount: index * 37,
    note: "x".repeat(120),
  };
}

const context: ExportRunContext = {
  filters: {},
  scope: {
    scope: "all",
    orgScope: "all_orgs",
    where: {},
    organizationId: "org_root",
    actorId: "perf",
  },
  columns: COLUMNS,
  batchSize: DEFAULT_BATCH_SIZE,
  now: new Date(0),
};

const directory = mkdtempSync(join(tmpdir(), "m42-perf-"));
const destinationPath = join(directory, `export.${format}`);

let peakHeapBytes = 0;
let peakRetainedBytes = 0;
let pagesSeen = 0;

/**
 * How many pages between forced collections.
 *
 * A `gc()` costs milliseconds, so sampling every page would make the harness
 * measure itself. Every fifth is often enough that an accumulation cannot hide
 * between two samples, and cheap enough that the elapsed figure still means
 * something. The FIRST page is always sampled, so a run short enough not to
 * reach the interval still reports a figure rather than a zero.
 */
const SAMPLE_EVERY_PAGES = 5;

function sampleHeap(): void {
  pagesSeen += 1;
  const used = process.memoryUsage().heapUsed;
  if (used > peakHeapBytes) peakHeapBytes = used;
  if (pagesSeen !== 1 && pagesSeen % SAMPLE_EVERY_PAGES !== 0) return;
  // The collection is what turns "allocated" into "retained" — see the note
  // above on why the naive readings could not tell those apart.
  globalThis.gc?.();
  const retained = process.memoryUsage().heapUsed;
  if (retained > peakRetainedBytes) peakRetainedBytes = retained;
}

const definition = {
  key: "perf.synthetic",
  label: "Synthetic",
  permission: "users.export",
  fileStem: "synthetic",
  filterSchema: { type: "object" as const, properties: {}, additionalProperties: false },
  scope: {
    model: "User",
    listPermission: "users.list",
    ownerNote: "synthetic rows have no operator owner.",
  },
  columns: COLUMNS,
  cursorField: "id",
  count: async () => rows,
  page: async (_context: ExportRunContext, after: string | null) => {
    const start = after === null ? 0 : Number(after) + 1;
    const end = Math.min(start + DEFAULT_BATCH_SIZE, rows);
    const page = [];
    for (let index = start; index < end; index += 1) page.push(syntheticRow(index));
    // Sampled per page rather than per row: the peak of interest is the moment
    // a page is alive AND the writer's buffers are full, which is here.
    sampleHeap();
    return { rows: page, nextCursor: end >= rows ? null : String(end - 1) };
  },
};

const startedAt = process.hrtime.bigint();
const result = await buildExportFile({
  definition,
  format,
  context,
  destinationPath,
  totalRows: rows,
});
const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1e6;

// After the run, with a collection first: what survives a GC is what was
// actually retained, as opposed to what had not been collected yet.
globalThis.gc?.();
const settledHeapBytes = process.memoryUsage().heapUsed;

rmSync(directory, { recursive: true, force: true });

process.stdout.write(
  JSON.stringify({
    rows,
    format,
    rowCount: result.rowCount,
    byteLength: result.byteLength,
    peakRowsHeld: result.peakRowsHeld,
    peakHeapBytes,
    peakRetainedBytes,
    settledHeapBytes,
    elapsedMs: Math.round(elapsedMs),
  }) + "\n",
);
