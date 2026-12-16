import { CsvWriter, toCsvDocument } from "./csv-writer.js";
import { JsonWriter, JsonlWriter, jsonValue, type WriterColumn } from "./json-writer.js";
import { XlsxWriter, safeSheetName, type SpreadsheetCell } from "./xlsx-writer.js";

export type { SpreadsheetCell, WriterColumn };
export { CsvWriter, toCsvDocument, XlsxWriter, JsonWriter, JsonlWriter, jsonValue, safeSheetName };
export { neutralise, denutralise } from "./formula-guard.js";

/**
 * What both writers are, so the export service never branches on format
 * (M42 T42.1b AC2).
 *
 * AC2 asks that a CSV and an XLSX of the same export carry IDENTICAL values
 * and differ only in encoding. The way to make that true is not to check it
 * afterwards — it is to have one code path produce both, handing the same
 * cells to whichever writer was asked for. Anything the two do differently
 * then lives in the twenty lines that encode a cell, rather than in two
 * exporters that started the same and drifted.
 */
export interface SpreadsheetWriter {
  /** Append one row. Await it: that is what applies backpressure. */
  row(cells: readonly SpreadsheetCell[]): Promise<void>;
  /** Close the file and return its byte length. */
  finish(): Promise<number>;
  /** Abandon it, leaving nothing a download could find. */
  discard(): Promise<void>;
  /** Rows written so far, the header included. */
  readonly rowCount: number;
}

/** The file extension and media type a format is served as. */
export const SPREADSHEET_ENCODINGS = {
  csv: { extension: "csv", contentType: "text/csv; charset=utf-8" },
  xlsx: {
    extension: "xlsx",
    contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  },
  // `application/x-ndjson` is what every reader that knows the format expects.
  // `application/jsonl` exists in the wild and is registered nowhere.
  jsonl: { extension: "jsonl", contentType: "application/x-ndjson; charset=utf-8" },
  json: { extension: "json", contentType: "application/json; charset=utf-8" },
} as const;

export type SpreadsheetFormat = keyof typeof SPREADSHEET_ENCODINGS;

/**
 * Open a writer for `format` at `path`.
 *
 * `columns` is read by the JSON writers alone (M57 T57.6). A CSV row and an
 * XLSX row are positional and need nothing but cells; a JSON object is keyed,
 * and the value's type has to be decided per column. Passing it here rather
 * than adding a second `row()` overload keeps the caller free of the branch —
 * the export service still hands the same cells to whichever writer it asked
 * for, which is the property this module exists to hold.
 *
 * It is optional, and a JSON writer opened without it produces objects with no
 * keys — so the two callers that can be asked for a JSON format both pass one:
 * `build-file.ts` passes `context.columns` and `template.ts` passes the
 * importer's. `failure-report.ts` does not, and does not need to: its signature
 * is `"csv" | "xlsx"`, so a JSON format cannot reach it.
 */
export function createSpreadsheetWriter(
  format: SpreadsheetFormat,
  path: string,
  sheetName: string,
  columns: readonly WriterColumn[] = [],
): SpreadsheetWriter {
  switch (format) {
    case "xlsx":
      return new XlsxWriter(path, sheetName);
    case "jsonl":
      return new JsonlWriter(path, columns);
    case "json":
      return new JsonWriter(path, columns);
    case "csv":
    default:
      return new CsvWriter(path);
  }
}
