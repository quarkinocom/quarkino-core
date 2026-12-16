import { createWriteStream, type WriteStream } from "node:fs";
import { unlink } from "node:fs/promises";
import { once } from "node:events";
import { csvCell } from "../../utils/csv.js";
import { neutralise } from "./formula-guard.js";
import type { SpreadsheetCell } from "./xlsx-writer.js";

/**
 * A streaming CSV writer (M42 T42.1b).
 *
 * The same shape as {@link XlsxWriter} on purpose — one row in, nothing
 * retained — so the export service drives either through one interface and
 * AC2's "the values are identical and only the encoding differs" is a property
 * of the code rather than of two writers being kept in step by hand.
 *
 * `src/utils/csv.ts` keeps the RFC-4180 cell rule and this uses it. What it
 * cannot be is `toCsv`, which takes the whole matrix: building the document as
 * a string is the precise failure this milestone was written to remove, and it
 * is what `services/form/csv-export.ts` does today (T42.1g retires it).
 *
 * ## UTF-8 with a BOM
 *
 * Excel on Windows reads a CSV in the system code page unless a byte-order
 * mark says otherwise, which turns every non-ASCII name into mojibake at the
 * exact moment somebody double-clicks the export. The BOM is three bytes and
 * is what makes an export of Persian or accented data survive the trip. Every
 * CSV reader in wide use tolerates it, and our own import strips it.
 */

/** UTF-8 byte-order mark — see the note above on Excel's code-page default. */
export const UTF8_BOM = "﻿";

/** RFC-4180 says CRLF, and Excel is the reader that cares. */
const LINE_ENDING = "\r\n";

/** The text a cell carries. Numbers keep their own notation; text is guarded. */
function renderCell(value: SpreadsheetCell): string {
  if (value === null) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (value instanceof Date) return value.toISOString();
  // A CSV is opened in a spreadsheet as readily as an XLSX is, so the guard is
  // the same one — see `formula-guard.ts` for why it is reversible.
  return neutralise(value);
}

/** One CSV record, already escaped. Exported so a test can assert a row alone. */
export function csvRow(cells: readonly SpreadsheetCell[]): string {
  return cells.map((cell) => csvCell(renderCell(cell))).join(",");
}

/**
 * A whole CSV document as a string, guarded (#955).
 *
 * The streaming {@link CsvWriter} is the right tool for an export that can be
 * large; two admin exports are small, build their matrix in memory and want a
 * string. They had their own builder — `toCsv` in `src/utils/csv.ts` — which
 * did RFC-4180 quoting and **no formula neutralisation**, so a customer whose
 * first name is `=cmd|'/c calc'!A0` attacked whoever opened the file.
 *
 * So the in-memory case lives here too, sharing `csvRow` with the streaming
 * one. That is the whole point: one place decides what a cell is, and a caller
 * cannot reach a document builder that skips the guard, because there is no
 * longer one to reach.
 *
 * The BOM is included for the reason the class states above — Excel reads a CSV
 * in the system code page without it, which turns every Persian name into
 * mojibake at the moment somebody double-clicks the export.
 */
export function toCsvDocument(rows: readonly (readonly SpreadsheetCell[])[]): string {
  return UTF8_BOM + rows.map(csvRow).join(LINE_ENDING);
}

/**
 * Build one `.csv` at `path`, one row at a time.
 *
 * Nothing is retained between {@link row} calls but the row counter, and
 * awaiting each row is what makes a fast producer wait for a slow disk rather
 * than queue the difference in memory.
 */
export class CsvWriter {
  readonly #path: string;
  readonly #out: WriteStream;
  #rowNumber = 0;
  #needsDrain = false;
  #finished = false;
  #byteLength = 0;

  constructor(path: string) {
    this.#path = path;
    this.#out = createWriteStream(path);
    this.#append(UTF8_BOM);
  }

  #append(chunk: string): void {
    this.#byteLength += Buffer.byteLength(chunk, "utf8");
    if (!this.#out.write(chunk)) this.#needsDrain = true;
  }

  /** Append one row. */
  async row(cells: readonly SpreadsheetCell[]): Promise<void> {
    this.#append(this.#rowNumber === 0 ? csvRow(cells) : LINE_ENDING + csvRow(cells));
    this.#rowNumber += 1;
    if (this.#needsDrain) {
      this.#needsDrain = false;
      await once(this.#out, "drain");
    }
  }

  /** How many rows have been written, the header included. */
  get rowCount(): number {
    return this.#rowNumber;
  }

  /** Close the file and return its byte length. */
  async finish(): Promise<number> {
    if (this.#finished) throw new Error("CsvWriter.finish() called twice");
    this.#finished = true;
    this.#out.end();
    await once(this.#out, "finish");
    return this.#byteLength;
  }

  /**
   * Abandon the file, leaving nothing a download could find.
   *
   * `end()` and WAIT, never `destroy()`. Destroying a stream with writes still
   * in flight throws `ERR_STREAM_DESTROYED` from the filesystem callback —
   * asynchronously, outside any try/catch, as an unhandled exception. In the
   * worker that would have crashed the process on every cancellation, and it
   * surfaced here as a suite that reported 5,285 passing tests and exit code 1.
   *
   * Ending first costs the few bytes already queued being written to a file
   * that is deleted on the next line, which is nothing.
   */
  async discard(): Promise<void> {
    if (this.#finished) return;
    this.#finished = true;
    this.#out.end();
    await once(this.#out, "close").catch(() => {});
    await unlink(this.#path).catch(() => {});
  }
}
