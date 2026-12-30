import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { resolveMessage } from "../../i18n/message-catalog.js";
import { createSpreadsheetWriter, type SpreadsheetCell } from "../../lib/spreadsheet/index.js";
import type { ResolvedImporter } from "./define.js";
import type { RowFailure } from "./apply.js";
import { normaliseHeader, type ParsedFile } from "./parse-file.js";
import type { ImportCellError } from "./types.js";

/**
 * The failure report (M42 T42.2d).
 *
 * ## The report IS the operator's file
 *
 * Not a log of what went wrong, and not a file we regenerate from the
 * importer's columns — the lines they uploaded, in the header they uploaded
 * them under, with one column added. That is what makes the cycle the task
 * asks for possible: open it, fix eleven values, upload the same file back.
 * Anything that restructures the file turns "fix eleven rows" back into "fix
 * the file", which is the ergonomics this exists to remove.
 *
 * Three consequences follow, and each is a rule rather than a preference:
 *
 * - **The header comes from the upload, never from the importer** — they differ
 *   the moment an operator adds a column of their own or omits a read-only one.
 * - **The added column must be one the importer will IGNORE.** See
 *   {@link reasonColumnHeader}; this is the one place a naming collision would
 *   turn a report into a data-corruption vector.
 * - **The cells are the operator's own text, untyped.** Not the values we
 *   parsed — a value that FAILED to parse has no parsed form, and re-rendering
 *   the ones that succeeded would quietly rewrite dates and numbers into our
 *   preferred spelling of them.
 *
 * ## AC5, and why it is nearly free here
 *
 * "The report contains no data the operator did not already supply" is true by
 * construction: every cell but the last is copied out of `originalRow`, and the
 * last is assembled from a message key and the offending value — which they
 * supplied too. Nothing is read from the database to build a report.
 */

/**
 * How many failed rows are stored per job (AC4).
 *
 * A bound rather than none, because "every row fails" is a routine mistake —
 * an operator uploads last quarter's file against a stricter importer and gets
 * fifty thousand failures, each carrying a full copy of its row. What is
 * bounded is the stored DETAIL; `TransferJob.failedCount` still carries the
 * true total, so the report never understates how much went wrong.
 *
 * Past the bound: storing stops, `rowErrorsTruncated` is set, and the report
 * says so in its own first line rather than looking complete. Correcting the
 * listed rows and uploading again produces the next batch, which terminates —
 * each pass either fixes rows or reveals the same ones again.
 */
export const MAX_STORED_ROW_ERRORS = 1_000;

/** One stored failure, as the report reads it back. */
export interface StoredRowError {
  rowNumber: number;
  errors: ImportCellError[];
  originalRow: string[];
}

/**
 * The header for the added reason column — guaranteed not to mean anything.
 *
 * 🔒 This is a correctness guard, not tidiness. `parse-file.ts` matches headers
 * against every importer column's KEY and LABEL, so a reason column that
 * happened to be called "Notes" against an importer with a `notes` column would
 * be read on re-upload as a VALUE for that column — and the operator's next
 * import would write our error messages into their data. Worse, a collision
 * with a column already in the file is a duplicate header, which refuses the
 * whole upload and makes the report unusable rather than merely wrong.
 *
 * So the label is checked against both sets and suffixed until it matches
 * neither. The suffix is deliberately ugly: a reader seeing "Why this row was
 * not imported (2)" learns that something in their file is called that already.
 */
export function reasonColumnHeader(
  headerLabels: readonly string[],
  importer: ResolvedImporter,
  locale: string,
): string {
  const taken = new Set<string>(headerLabels.map(normaliseHeader));
  for (const column of importer.columns) {
    taken.add(normaliseHeader(column.key));
    taken.add(normaliseHeader(column.label));
  }

  const base = resolveMessage("transfer.import.report.reason_column", locale);
  if (!taken.has(normaliseHeader(base))) return base;
  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${base} (${suffix})`;
    if (!taken.has(normaliseHeader(candidate))) return candidate;
  }
}

/**
 * One row's failures as a sentence an operator can act on (AC3).
 *
 * Rendered HERE, at read time, in the reader's language — never stored. What is
 * stored is the key and the offending value, so the same failure reads in
 * Persian for one operator and English for the next, and a message we improve
 * next month improves for reports already on disk.
 *
 * The column is named by its LABEL rather than its key, because the label is
 * what the operator sees at the top of the column they have to go and fix.
 */
export function renderRowReason(
  errors: readonly ImportCellError[],
  importer: ResolvedImporter,
  locale: string,
): string {
  const labels = new Map(importer.columns.map((column) => [column.key, column.label]));
  return errors
    .map((error) => {
      const message = resolveMessage(error.key, locale, {
        // `key`: a sentence written for the editor names the key it did not find.
        params: { value: error.value, column: error.column, key: error.value },
      });
      // Not every failure has a column. `write_failed` and `service_failed`
      // are about the row as a whole, and blaming a column at random would send
      // the operator to the wrong place in their spreadsheet. `out_of_scope` DOES carry one — the
      // match column — and naming it is right: the reference is where they
      // look to see which record was refused.
      const label = labels.get(error.column);
      if (label === undefined) return message;
      return resolveMessage("transfer.import.report.row_reason", locale, {
        params: { column: label, message },
      });
    })
    .join(" ");
}

export interface FailureReportInput {
  /** The header of the file the operator uploaded, exactly as they wrote it. */
  headerLabels: string[];
  rowErrors: StoredRowError[];
  /** True when more rows failed than were stored — see MAX_STORED_ROW_ERRORS. */
  truncated: boolean;
  /** The true number of failed rows, bounded or not. */
  failedCount: number;
}

/**
 * The report as rows of cells: the header, then one line per failed row.
 *
 * Pure, and deliberately separate from writing a file. The rule this task turns
 * on — "the report is the upload plus one column" — is a property of these
 * rows, and a test that asserts it should not have to open a ZIP to do so.
 */
export function failureReportRows(
  input: FailureReportInput,
  importer: ResolvedImporter,
  locale: string,
): SpreadsheetCell[][] {
  const reasonHeader = reasonColumnHeader(input.headerLabels, importer, locale);
  const width = input.headerLabels.length;
  const rows: SpreadsheetCell[][] = [[...input.headerLabels, reasonHeader]];

  if (input.truncated) {
    // On its own line above the data, in the reason column, so it is impossible
    // to read the report as complete — and in the reason column specifically
    // because that is the one column the importer ignores on re-upload. A
    // banner in column A would be a row of garbage the next import has to
    // refuse.
    rows.push([
      ...Array.from({ length: width }, () => null),
      resolveMessage("transfer.import.report.truncated", locale, {
        params: { detail: input.rowErrors.length },
      }),
    ]);
  }

  for (const rowError of input.rowErrors) {
    // Padded and trimmed to the header's width: a stored row from a ragged file
    // must not push the reason cell out of its column.
    const cells: SpreadsheetCell[] = Array.from(
      { length: width },
      (_, index) => rowError.originalRow[index] ?? "",
    );
    rows.push([...cells, renderRowReason(rowError.errors, importer, locale)]);
  }

  return rows;
}

/** Write the report to `path` in the format the operator uploaded. */
export async function writeFailureReport(
  path: string,
  format: "csv" | "xlsx",
  rows: readonly SpreadsheetCell[][],
  sheetName = "errors",
): Promise<number> {
  const writer = createSpreadsheetWriter(format, path, sheetName);
  try {
    for (const row of rows) await writer.row(row);
    return await writer.finish();
  } catch (error) {
    await writer.discard();
    throw error;
  }
}

/**
 * Store what a run refused, bounded, and record the header to read it back with
 * (AC1, AC4).
 *
 * Called once at the end of a run rather than per row: the failures are already
 * in memory, one statement is cheaper than N, and — the reason that actually
 * decides it — a per-row write inside the apply loop would land inside
 * all-or-nothing's transaction and be rolled back with everything else. The
 * failures of a run that applied NOTHING are exactly the ones the operator
 * needs most.
 */
export async function storeRowFailures(
  jobId: string,
  parsed: Pick<ParsedFile, "headerLabels" | "rows">,
  failures: readonly RowFailure[],
): Promise<{ stored: number; truncated: boolean }> {
  const rawByRow = new Map(parsed.rows.map((row) => [row.rowNumber, row.raw]));
  const kept = failures.slice(0, MAX_STORED_ROW_ERRORS);
  const truncated = failures.length > kept.length;

  await prisma.transferJob.update({
    where: { id: jobId },
    data: {
      inputHeader: parsed.headerLabels,
      failedCount: failures.length,
      rowErrorsTruncated: truncated,
    },
  });

  if (kept.length > 0) {
    await prisma.transferRowError.createMany({
      data: kept.map((failure) => ({
        jobId,
        rowNumber: failure.rowNumber,
        errors: failure.errors as unknown as Prisma.InputJsonValue,
        // A failure whose row is not in the parsed set cannot happen today, and
        // an empty array is the honest record of it if it ever does — better
        // than a report line silently borrowing another row's cells.
        originalRow: rawByRow.get(failure.rowNumber) ?? [],
      })),
    });
  }

  return { stored: kept.length, truncated };
}

/**
 * The job columns a report is built from.
 *
 * Taken as a ROW rather than an id, deliberately. Reading the job by id here
 * would be a read of an organisation-scoped model that narrows by nothing, and
 * the only thing standing between that and somebody else's failure report would
 * be every future caller remembering to authorise first. Requiring the row
 * means the caller must already have obtained it — which it can only do through
 * `requireOwnTransferJob`.
 */
export interface FailureReportJob {
  id: string;
  inputHeader: unknown;
  failedCount: number | null;
  rowErrorsTruncated: boolean;
}

/** What a run refused, read back for the report. */
export async function loadFailureReport(job: FailureReportJob): Promise<FailureReportInput | null> {
  if (!Array.isArray(job.inputHeader)) return null;
  const header: unknown[] = job.inputHeader;

  // Scoped through the job, which the caller has already authorised.
  const stored = await prisma.transferRowError.findMany({
    where: { jobId: job.id },
    orderBy: { rowNumber: "asc" },
  });
  if (stored.length === 0) return null;

  return {
    // Narrowed rather than stringified: the column is `Json`, so its element
    // type admits objects, and `String({})` would put "[object Object]" at the
    // top of a report column. Only this code writes it, and it only ever writes
    // strings — anything else is corruption, and an empty header cell says so
    // more honestly than a stringified object.
    headerLabels: header.map((label) => (typeof label === "string" ? label : "")),
    rowErrors: stored.map((row) => ({
      rowNumber: row.rowNumber,
      errors: row.errors as unknown as ImportCellError[],
      originalRow: (row.originalRow as unknown as unknown[]).map((cell) =>
        typeof cell === "string" ? cell : "",
      ),
    })),
    truncated: job.rowErrorsTruncated,
    failedCount: job.failedCount ?? stored.length,
  };
}

/**
 * The failure report as a file, ready to send (F-252).
 *
 * The rows were stored at the end of every run and `loadFailureReport` read
 * them back, but nothing rendered them, so an operator told "eleven rows
 * failed" had no way to see which. The report is the upload's own format: a
 * spreadsheet comes back as a spreadsheet, and anything else as CSV, which is
 * what a JSONL file's rows read as in a spreadsheet anyway.
 *
 * Null when there is nothing to report: a job that stored no failed rows.
 */
export async function buildFailureReport(
  job: FailureReportJob & { format: string },
  importer: ResolvedImporter,
  locale: string,
): Promise<{ bytes: Buffer; format: "csv" | "xlsx" } | null> {
  const input = await loadFailureReport(job);
  if (!input) return null;
  const format = job.format === "XLSX" ? "xlsx" : "csv";
  const scratch = await mkdtemp(join(tmpdir(), "qc-failures-"));
  const path = join(scratch, `failures.${format}`);
  try {
    await writeFailureReport(path, format, failureReportRows(input, importer, locale));
    return { bytes: await readFile(path), format };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
