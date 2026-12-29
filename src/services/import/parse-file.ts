import { AppError } from "../../utils/app-error.js";
import { ERROR_CODES } from "../../i18n/error-codes.js";
import {
  DEFAULT_CSV_LIMITS,
  CsvReadError,
  readCsv,
  type CsvLimits,
} from "../../lib/spreadsheet/csv-reader.js";
import { readJsonl } from "../../lib/spreadsheet/jsonl-reader.js";
import { XlsxReadError, readXlsx } from "../../lib/spreadsheet/xlsx-reader.js";
import { DEFAULT_ZIP_LIMITS, type ZipLimits } from "../../lib/spreadsheet/zip-reader.js";
import { cellText, coerceCell, isCellError, type SourceCell } from "./coerce.js";
import type { ResolvedImporter } from "./define.js";
import type { ImportCellError, ImportValue, RowOutcome } from "./types.js";

/**
 * A file to rows, with the header mapped and every cell typed
 * (M42 T42.2a AC2, AC3, AC4).
 *
 * ## The header rule, stated once (AC4)
 *
 * - **A missing REQUIRED column refuses the whole file, before a single row is
 *   read.** A required column is any writable one; without it the import cannot
 *   do what the operator asked, and discovering that on row 900 of 1,000 is the
 *   ergonomics this milestone exists to fix. One the definition calls
 *   `optional` is not owed, and is reported like a read-only one.
 * - **A missing read-only column is fine.** It carries nothing we would write.
 * - **An extra column is IGNORED, and reported.** Not refused: an operator who
 *   adds a "notes to self" column while correcting a file is doing something
 *   reasonable, and refusing it would make the correct-and-re-upload cycle of
 *   T42.2d fail on a column we do not even read. But it IS named in the result,
 *   because an ignored column is also what a misspelled header looks like, and
 *   an operator who typed `amount_minr` needs to be told rather than left
 *   wondering why nothing changed.
 * - **A duplicate header refuses the file.** Two columns claiming one key is
 *   ambiguous, and picking either is a guess.
 *
 * Headers are matched on the exporter's column KEY first and its LABEL second,
 * both trimmed and case-insensitively — because the file an operator corrects
 * is the one an export produced, and that file carries labels.
 */

/**
 * A file this import cannot read, answered as a 400 with its own message key
 * (F-250). It was a plain `Error`, so every refusal of a file, an empty one or
 * a missing column alike, reached the client as a 500 with nothing translated.
 */
export class ImportFileError extends AppError {
  constructor(
    readonly key: string,
    readonly detail?: string,
  ) {
    super(
      400,
      ERROR_CODES.BAD_REQUEST,
      detail ? `${key}: ${detail}` : key,
      undefined,
      key,
      detail === undefined ? undefined : { detail },
    );
    this.name = "ImportFileError";
  }
}

export interface ParsedFile {
  /** Column keys in the order the file carries them; null for an ignored column. */
  header: (string | null)[];
  /**
   * The header EXACTLY as the file wrote it, extra columns included.
   *
   * Kept because the failure report of T42.2d has to be the operator's own
   * file with one column added — not a file we regenerate from the importer's
   * columns. Those two differ whenever the operator added a column of their
   * own or omitted a read-only one, and a report that silently restructures
   * the file is a report AC2 will not accept.
   */
  headerLabels: string[];
  /** Headers present in the file that the importer does not know. */
  extraColumns: string[];
  /** Read-only columns the file omitted — allowed, and worth saying. */
  missingOptional: string[];
  rows: ParsedRow[];
}

export interface ParsedRow {
  /** The row number as the FILE counts it, so an error can be found by a human. */
  rowNumber: number;
  /**
   * The row's own cells as text, aligned to {@link ParsedFile.headerLabels}.
   *
   * The file's bytes, before {@link denutralise} and before typing — so a
   * report built from this carries what the operator supplied and nothing
   * else (T42.2d AC5), and re-reading that report yields the same values
   * again.
   */
  raw: string[];
  outcome: RowOutcome;
}

export interface ParseLimits {
  csv: CsvLimits;
  zip: ZipLimits;
}

export const DEFAULT_PARSE_LIMITS: ParseLimits = {
  csv: DEFAULT_CSV_LIMITS,
  zip: DEFAULT_ZIP_LIMITS,
};

/** Stands in for a cell a short row never wrote. */
const EMPTY_CELL: SourceCell = { kind: "empty" };

/**
 * Normalise a header cell for matching: trimmed, folded, no zero-width junk.
 *
 * Exported because the failure report's added column has to be checked against
 * the same fold this matcher uses (T42.2d). A collision guard that folds even
 * slightly differently from the matcher it is guarding is not a guard.
 */
export function normaliseHeader(text: string): string {
  return (
    text
      // Escaped rather than literal: zero-width characters written into source
      // are invisible to a reviewer, and a header pasted from a web page carries
      // them often enough to matter.
      .replace(/[\u200B-\u200D\uFEFF]/g, "")
      .trim()
      .toLowerCase()
  );
}

/**
 * Read a file into typed rows, or refuse it.
 *
 * The format is taken from the job rather than sniffed from the bytes: an
 * operator who uploads a CSV named `.xlsx` gets a keyed refusal, which is more
 * useful than a reader that quietly copes and then disagrees with the next
 * tool about what the file was.
 */
export async function parseImportFile(
  buffer: Buffer,
  format: "csv" | "xlsx" | "jsonl",
  importer: ResolvedImporter,
  limits: ParseLimits = DEFAULT_PARSE_LIMITS,
): Promise<ParsedFile> {
  const grid = await readGrid(buffer, format, limits);
  if (grid.length === 0) throw new ImportFileError("transfer.import.file.empty");

  const [headerRow, ...bodyRows] = grid;
  const mapping = mapHeader(headerRow!.cells, importer);

  const rows: ParsedRow[] = [];
  for (const row of bodyRows) {
    // A row that is entirely blank is skipped rather than reported as a
    // hundred failures: trailing empty rows are what a spreadsheet leaves
    // behind when somebody deletes content instead of deleting rows.
    if (row.cells.every((cell) => cellText(cell).trim() === "")) continue;
    rows.push({
      rowNumber: row.rowNumber,
      // Padded to the header's width: a spreadsheet stops writing cells at the
      // last non-empty one, so a short row is normal, and a report line
      // narrower than its header is not re-uploadable.
      raw: mapping.report.headerLabels.map((_, index) => cellText(row.cells[index] ?? EMPTY_CELL)),
      outcome: coerceRow(row.cells, mapping, importer),
    });
  }

  return { ...mapping.report, rows };
}

/** Both readers, reduced to one shape: rows of cells with the file's own numbers. */
async function readGrid(
  buffer: Buffer,
  format: "csv" | "xlsx" | "jsonl",
  limits: ParseLimits,
): Promise<{ rowNumber: number; cells: SourceCell[] }[]> {
  try {
    if (format === "jsonl") {
      // The reader emits a synthetic header row of KEYS, so the mapping below
      // runs unchanged — `mapHeader` matches on key before label, which is the
      // behaviour T57.2's sabotage established is load-bearing.
      return readJsonl(buffer, limits.csv);
    }
    if (format === "csv") {
      return readCsv(buffer, limits.csv).map((cells, index) => ({
        rowNumber: index + 1,
        cells: cells.map((text) => ({ kind: "csv" as const, text })),
      }));
    }
    const sheet = await readXlsx(buffer, limits.zip);
    return sheet.rows.map((row) => ({ rowNumber: row.rowNumber, cells: row.cells }));
  } catch (error) {
    // Every reader refusal is already a message key; this only re-labels them
    // so a caller has one error type to catch. The key is never rewritten,
    // because the key is what tells the operator which of the refusals it was.
    // `JsonlReadError` extends `CsvReadError`, so it is caught here too and
    // keeps its own key — which is the point of it having one.
    if (error instanceof CsvReadError || error instanceof XlsxReadError) {
      throw new ImportFileError(error.key, error.detail);
    }
    throw error;
  }
}

interface HeaderMapping {
  /** Column key at each file position, or null where the file has an extra. */
  positions: (string | null)[];
  report: Omit<ParsedFile, "rows">;
}

function mapHeader(headerCells: readonly SourceCell[], importer: ResolvedImporter): HeaderMapping {
  const byKey = new Map<string, string>();
  for (const column of importer.columns) {
    byKey.set(normaliseHeader(column.key), column.key);
    byKey.set(normaliseHeader(column.label), column.key);
  }
  // A column this operator may not write (#758). Recognised so it can be
  // REFUSED: left unrecognised, it would be an extra column, ignored — and the
  // operator would believe the costs in it had been imported.
  const withheld = new Map<string, string>();
  for (const column of importer.withheldColumns ?? []) {
    withheld.set(normaliseHeader(column.key), column.key);
    withheld.set(normaliseHeader(column.label), column.key);
  }

  const positions: (string | null)[] = [];
  const headerLabels: string[] = [];
  const extraColumns: string[] = [];
  const seen = new Set<string>();

  for (const cell of headerCells) {
    const text = cellText(cell);
    headerLabels.push(text);
    const forbidden = withheld.get(normaliseHeader(text));
    if (forbidden !== undefined) {
      throw new ImportFileError("transfer.import.file.column_forbidden", forbidden);
    }
    const key = byKey.get(normaliseHeader(text));
    if (key === undefined) {
      positions.push(null);
      if (text.trim() !== "") extraColumns.push(text.trim());
      continue;
    }
    if (seen.has(key)) {
      throw new ImportFileError("transfer.import.file.duplicate_column", key);
    }
    seen.add(key);
    positions.push(key);
  }

  // Where any one match column names a record (`match.anyOf`), none of them is
  // owed for being writable either: the file's debt is one of them, below.
  const alternatives = new Set(importer.match.anyOf ? importer.match.columns : []);
  const optional = new Set(importer.optional ?? []);
  const missingRequired = importer.writableColumns
    .filter(
      (column) =>
        !seen.has(column.key) && !alternatives.has(column.key) && !optional.has(column.key),
    )
    .map((column) => column.key);
  if (missingRequired.length > 0) {
    throw new ImportFileError("transfer.import.file.missing_columns", missingRequired.join(", "));
  }

  // A match column the file omits is fatal too, even when it is read-only:
  // without it no row can find its record, so every row would create a
  // duplicate. That is a worse outcome than a refusal by a wide margin.
  if (importer.match.anyOf) {
    if (!importer.match.columns.some((key) => seen.has(key))) {
      throw new ImportFileError(
        "transfer.import.file.missing_any_match_column",
        importer.match.columns.join(", "),
      );
    }
  } else {
    const missingMatch = importer.match.columns.filter((key) => !seen.has(key));
    if (missingMatch.length > 0) {
      throw new ImportFileError(
        "transfer.import.file.missing_match_columns",
        missingMatch.join(", "),
      );
    }
  }

  const missingOptional = importer.columns
    .filter((column) => (column.readOnly || optional.has(column.key)) && !seen.has(column.key))
    .map((column) => column.key);

  return {
    positions,
    report: { header: positions, headerLabels, extraColumns, missingOptional },
  };
}

/** One row's cells to typed values, collecting every failure rather than the first. */
function coerceRow(
  cells: readonly SourceCell[],
  mapping: HeaderMapping,
  importer: ResolvedImporter,
): RowOutcome {
  const byKey = new Map(importer.columns.map((column) => [column.key, column]));
  const values: Record<string, ImportValue> = {};
  const errors: ImportCellError[] = [];

  mapping.positions.forEach((key, index) => {
    if (key === null) return;
    const column = byKey.get(key);
    if (!column) return;
    const cell = cells[index] ?? { kind: "empty" as const };
    const coerced = coerceCell(cell, column);
    // Every cell, not just up to the first failure: an operator fixing a row
    // wants all of its problems at once, and a report that reveals them one
    // upload at a time is the ergonomics T42.2d is about.
    if (isCellError(coerced)) errors.push(coerced);
    else values[key] = coerced;
  });

  return errors.length > 0 ? { ok: false, errors } : { ok: true, values };
}
