import { createWriteStream, type WriteStream } from "node:fs";
import { unlink } from "node:fs/promises";
import { once } from "node:events";
import type { SpreadsheetCell } from "./xlsx-writer.js";

/**
 * The two JSON writers (M57 T57.6, #377).
 *
 * ## Why a spreadsheet is a lossy transport, and this is the fix
 *
 * A migration through CSV or XLSX loses data in ways nobody sees until later:
 * a 15-digit id becomes `1.00E+15`, a postcode `007` becomes `7`, `1/2/2026`
 * is guessed into a month somebody did not mean. None of that is our encoder's
 * fault — it is what a spreadsheet does to text that looks like a number —
 * and none of it can be fixed inside a format whose only type is "cell".
 *
 * JSON carries the type the exporter DECLARED. A `text` column stays a string,
 * a `money` column stays an integer count of minor units, a `date` stays an
 * ISO-8601 string, a blank stays `null`. That makes this a correctness
 * feature rather than a convenience one, and it is the reason the format is
 * worth adding rather than telling operators to be careful.
 *
 * ## The writers need the COLUMNS, which is the one interface change
 *
 * `SpreadsheetWriter.row()` takes a positional array of cells, because a CSV
 * row is positional and an XLSX row is too. A JSON object is not: it is keyed,
 * and the value's TYPE has to be decided per column. So a writer may be handed
 * the column list, and the two JSON writers are the only ones that read it.
 *
 * The header row is still passed in — the export service does not branch on
 * format, which is the property `index.ts` exists to keep — and the JSON
 * writers simply discard it. Its information is already in `columns`, and
 * emitting an object keyed by LABEL would make the file depend on the
 * operator's language.
 */

/** What a JSON writer needs to know about one column. */
export interface WriterColumn {
  /** The machine key. JSON objects are keyed by this, never by the label. */
  key: string;
  /**
   * The declared type. `text` is the one that matters most: a text column
   * whose value looks like a number must stay a string, or the format loses
   * exactly the data it was added to preserve.
   */
  type: string;
}

/**
 * One cell as JSON, decided by its column's declared type.
 *
 * The default branch is deliberately `String(value)` rather than "pass it
 * through": an unrecognised column type must not silently produce a number for
 * a value the exporter called text.
 */
export function jsonValue(value: SpreadsheetCell, column: WriterColumn | undefined): unknown {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();

  switch (column?.type) {
    case "money":
    case "integer":
      // An integer count of minor units, and `null` rather than a guess when
      // the cell is not one — a money column carrying `NaN` would be worse
      // than a money column carrying nothing.
      if (typeof value === "number") return Number.isFinite(value) ? value : null;
      return value === "" ? null : Number.isFinite(Number(value)) ? Number(value) : null;
    case "number":
      if (typeof value === "number") return Number.isFinite(value) ? value : null;
      return value === "" ? null : Number.isFinite(Number(value)) ? Number(value) : null;
    case "boolean":
      if (typeof value === "boolean") return value;
      return value === "" ? null : String(value).toLowerCase() === "true";
    case "date":
      // An ISO-8601 STRING, never a JSON number. A timestamp as a number is a
      // date whose timezone and precision are a reader's guess.
      return value === "" ? null : String(value);
    case "text":
    default:
      // The whole point of the format. `007` stays `"007"`; a spreadsheet
      // would have made it `7` and no reader could tell.
      if (value === "") return null;
      return typeof value === "string" ? value : String(value);
  }
}

/** The shared stream mechanics — identical to `CsvWriter`'s, for the same reasons. */
abstract class JsonStreamWriter {
  readonly #path: string;
  readonly #out: WriteStream;
  protected rowNumber = 0;
  #needsDrain = false;
  #finished = false;
  #byteLength = 0;
  protected readonly columns: readonly WriterColumn[];

  constructor(path: string, columns: readonly WriterColumn[]) {
    this.#path = path;
    this.#out = createWriteStream(path);
    this.columns = columns;
  }

  protected append(chunk: string): void {
    this.#byteLength += Buffer.byteLength(chunk, "utf8");
    if (!this.#out.write(chunk)) this.#needsDrain = true;
  }

  protected async drain(): Promise<void> {
    if (!this.#needsDrain) return;
    this.#needsDrain = false;
    await once(this.#out, "drain");
  }

  /** The row as an object keyed by column KEY, or null for the header. */
  protected objectFor(cells: readonly SpreadsheetCell[]): Record<string, unknown> | null {
    // Row 0 is the header, and it is discarded: the keys are already in
    // `columns`, and an object keyed by LABEL would make the file depend on
    // whichever language the operator's admin was in.
    if (this.rowNumber === 0) return null;
    const out: Record<string, unknown> = {};
    this.columns.forEach((column, index) => {
      out[column.key] = jsonValue(cells[index] ?? null, column);
    });
    return out;
  }

  get rowCount(): number {
    return this.rowNumber;
  }

  protected abstract closing(): string;

  async finish(): Promise<number> {
    if (this.#finished) throw new Error("JSON writer finish() called twice");
    this.#finished = true;
    this.append(this.closing());
    this.#out.end();
    await once(this.#out, "finish");
    return this.#byteLength;
  }

  /**
   * Abandon the file.
   *
   * `end()` and WAIT, never `destroy()` — destroying a stream with writes in
   * flight throws `ERR_STREAM_DESTROYED` asynchronously from a filesystem
   * callback, outside any try/catch. `CsvWriter` carries the full account of
   * the day that cost a lane a green suite with exit code 1.
   */
  async discard(): Promise<void> {
    if (!this.#finished) {
      this.#finished = true;
      this.#out.end();
      await once(this.#out, "finish");
    }
    await unlink(this.#path).catch(() => undefined);
  }
}

/**
 * Newline-delimited JSON: one object per line.
 *
 * The three rules the specification states, and each of them is a decision a
 * reader depends on: every line is a valid JSON **object**, the file ends with
 * a newline, and there is **no BOM**. A BOM would make the first line fail
 * `JSON.parse` in every strict reader — the exact opposite of the CSV writer's
 * reasoning, where the BOM is what makes Excel read UTF-8.
 */
export class JsonlWriter extends JsonStreamWriter {
  async row(cells: readonly SpreadsheetCell[]): Promise<void> {
    const object = this.objectFor(cells);
    this.rowNumber += 1;
    if (object === null) return;
    this.append(`${JSON.stringify(object)}\n`);
    await this.drain();
  }

  protected closing(): string {
    return "";
  }
}

/**
 * A JSON array, STREAMED — `[`, then rows, then `]`.
 *
 * Never a buffered `JSON.stringify(rows)`. The whole engine exists so a
 * definition never holds a result set, and a writer that assembled the document
 * in memory would put the ceiling back one layer down, where it would be found
 * by the first export large enough to matter.
 */
export class JsonWriter extends JsonStreamWriter {
  #wroteAny = false;

  async row(cells: readonly SpreadsheetCell[]): Promise<void> {
    const object = this.objectFor(cells);
    this.rowNumber += 1;
    if (object === null) {
      this.append("[");
      return;
    }
    this.append(`${this.#wroteAny ? ",\n" : "\n"}  ${JSON.stringify(object)}`);
    this.#wroteAny = true;
    await this.drain();
  }

  protected closing(): string {
    // An export with a header and no rows must still be `[]` rather than `[`.
    return this.rowNumber === 0 ? "[]\n" : this.#wroteAny ? "\n]\n" : "]\n";
  }
}
