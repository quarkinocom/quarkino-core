import { createSpreadsheetWriter, type SpreadsheetCell } from "../../lib/spreadsheet/index.js";
import type { ExportColumn, ExportFormat, ExportRunContext, ExporterDefinition } from "./types.js";

/**
 * Turn a definition and a scope into a file on disk (M42 T42.1b).
 *
 * ## The one property this file exists to have
 *
 * Peak memory does not grow with the row count. Not "is small" — does not
 * GROW. The Quark precedent's exporter implemented `FromCollection` and cached
 * the whole result set, which is the naive implementation that works in
 * development and fails on the first real dataset; #85 predicted exactly that
 * failure and the precedent had already made it.
 *
 * Three things together are what make the guarantee, and all three have to
 * hold or none of them helps:
 *
 * 1. **Keyset paging.** The definition returns one page and the cursor to
 *    resume from. Never `OFFSET`: an `OFFSET 900000` re-walks nine hundred
 *    thousand rows in order to skip them, so a naive paged export gets
 *    quadratically slower while looking fine on the first three pages.
 * 2. **One page alive at a time.** The previous page is unreferenced before
 *    the next is asked for. {@link BuildExportResult.peakRowsHeld} reports the
 *    high-water mark so a test can assert this STRUCTURALLY rather than
 *    inferring it from a memory reading (AC6).
 * 3. **Awaited writes.** Every `row()` is awaited, so when the disk falls
 *    behind, the read side waits instead of queueing the difference in memory.
 *    Dropping the await is the one-character edit that turns this back into
 *    the precedent, which is why it is worth naming here.
 */

/** How many rows one database round trip fetches. */
export const DEFAULT_BATCH_SIZE = 500;

/**
 * How often progress is written, as a fraction of the total.
 *
 * Per row would be a write storm — a hundred thousand rows would mean a
 * hundred thousand updates to the same row, which costs more than the export
 * (T42.1e AC4). Per page would still be two hundred writes for that export.
 * Every whole percent is at most a hundred, whatever the size.
 */
const PROGRESS_STEP_PERCENT = 1;

export interface BuildExportOptions {
  /**
   * Whatever is producing the rows.
   *
   * Structural rather than `ExporterDefinition`, because this function only
   * ever uses the two members named — and since T43.3d a report's already
   * computed result is the other thing that satisfies it. An exporter
   * definition still passes itself; nothing about M42's contract moved.
   */
  definition: Pick<ExporterDefinition, "label" | "page">;
  format: ExportFormat;
  context: ExportRunContext;
  /** Where the file is assembled. The caller owns it and uploads it afterwards. */
  destinationPath: string;
  /** How many rows the run expects, for the progress figure. */
  totalRows: number;
  /** Called at a bounded cadence with a whole percentage. */
  onProgress?: (percent: number, rowsWritten: number) => Promise<void> | void;
  /**
   * Asked BETWEEN pages, which is the only safe point: cancelling mid-write
   * leaves a partial file, and the partial file is what T42.1e AC2 has to
   * remove.
   */
  shouldCancel?: () => Promise<boolean> | boolean;
}

export interface BuildExportResult {
  /** The file, or null when the run was cancelled and the partial removed. */
  path: string | null;
  byteLength: number;
  /** Data rows written, NOT counting the header. */
  rowCount: number;
  cancelled: boolean;
  /**
   * The most rows held in memory at once — the structural half of AC1.
   *
   * A number that equals the batch size for a ten-row export and for a
   * ten-million-row one is the assertion; a memory reading that happens to be
   * flat on this machine today is the corroboration.
   */
  peakRowsHeld: number;
}

/** The header row: the labels, in file order. */
export function headerCells(columns: readonly ExportColumn[]): SpreadsheetCell[] {
  return columns.map((column) => column.label);
}

/**
 * One row's cells, in file order.
 *
 * A column the definition did not write becomes an empty cell rather than the
 * string "undefined". Absent and empty are the same thing in a spreadsheet,
 * and inventing a difference here would be inventing one the file cannot carry.
 */
export function rowCells(
  row: Record<string, SpreadsheetCell>,
  columns: readonly ExportColumn[],
): SpreadsheetCell[] {
  return columns.map((column) => row[column.key] ?? null);
}

export async function buildExportFile(options: BuildExportOptions): Promise<BuildExportResult> {
  const { definition, format, context, destinationPath, totalRows } = options;
  // The columns reach the writer because a JSON object is keyed and typed
  // where a spreadsheet row is positional (T57.6). Every other writer ignores
  // them, so the service still does not branch on format.
  const writer = createSpreadsheetWriter(
    format,
    destinationPath,
    definition.label,
    context.columns,
  );

  let rowCount = 0;
  let peakRowsHeld = 0;
  let lastReportedPercent = 0;
  let cursor: string | null = null;

  try {
    await writer.row(headerCells(context.columns));

    for (;;) {
      // Between pages, never mid-page — see `shouldCancel` above.
      if (await options.shouldCancel?.()) {
        await writer.discard();
        return { path: null, byteLength: 0, rowCount, cancelled: true, peakRowsHeld };
      }

      const page = await definition.page(context, cursor);
      peakRowsHeld = Math.max(peakRowsHeld, page.rows.length);

      for (const row of page.rows) {
        await writer.row(rowCells(row, context.columns));
        rowCount += 1;
      }

      if (totalRows > 0 && options.onProgress) {
        const percent = Math.min(99, Math.floor((rowCount / totalRows) * 100));
        if (percent >= lastReportedPercent + PROGRESS_STEP_PERCENT) {
          lastReportedPercent = percent;
          await options.onProgress(percent, rowCount);
        }
      }

      // `nextCursor: null` is the end. A page shorter than the batch is NOT
      // the end on its own — a filtered read can return a short page and still
      // have rows behind it — so the definition says when it is done rather
      // than the engine guessing from a length.
      cursor = page.nextCursor;
      if (cursor === null) break;
    }

    const byteLength = await writer.finish();
    return { path: destinationPath, byteLength, rowCount, cancelled: false, peakRowsHeld };
  } catch (error) {
    // A failed export leaves nothing addressable (T42.1c AC6). The partial
    // file is the thing that would otherwise be served by a download that
    // checked only the token.
    await writer.discard();
    throw error;
  }
}
