import { decodeCsv, CsvReadError, type CsvLimits, DEFAULT_CSV_LIMITS } from "./csv-reader.js";
import type { RawCell } from "./xlsx-reader.js";

/**
 * Reading newline-delimited JSON (M57 T57.6, #377).
 *
 * The import half of the format that exists because a spreadsheet is lossy. A
 * JSONL file states each value's type, so this reader does not have to guess
 * whether `007` was a number somebody formatted or a postcode — it was a JSON
 * string, and it stays one.
 *
 * ## It produces the SAME cell shapes the other readers do
 *
 * Nothing downstream learns that a third format exists: a JSON string becomes
 * `{ kind: "text" }`, a number becomes `{ kind: "number" }` carrying its own
 * digits as `raw`, a boolean becomes `{ kind: "boolean" }`, and `null` or an
 * absent key becomes `{ kind: "empty" }`. `coerce.ts` then applies the column's
 * DECLARED type exactly as it does for a CSV, so a `text` column holding a JSON
 * number is still recovered from `raw` rather than from a double.
 *
 * ## Keyed by key, so a synthetic header row leads
 *
 * `parse-file.ts` works in rows of positional cells with a header first, and
 * that is worth preserving rather than special-casing: the header mapping, the
 * duplicate-column refusal, `extraColumns` and `missingOptional` are all rules
 * an operator depends on, and a second path through them would be a second set
 * of answers. So this reader collects the union of keys across the file, emits
 * them as row 1, and lines up each object's values underneath.
 *
 * The union rather than the first line's keys: JSONL does not require every
 * object to carry every key, and a file whose first row happens to omit an
 * optional column must not silently drop that column for every later row.
 *
 * ## The encoding rules are the CSV reader's, and one is inverted
 *
 * Bytes are decoded by `decodeCsv` — a BOM is honoured, and bytes that are not
 * valid UTF-8 are REFUSED rather than guessed into Windows-1252, for the reason
 * that file states at length. What differs is that the JSONL *writer* emits no
 * BOM, because a BOM makes the first line fail `JSON.parse` in a strict reader.
 * Tolerating one on the way in and never writing one is the right asymmetry:
 * be liberal about what somebody else's tool produced, strict about ours.
 */

/** Bounds a JSONL file is parsed under. The CSV reader's, for the same reasons. */
export type JsonlLimits = CsvLimits;
export const DEFAULT_JSONL_LIMITS: JsonlLimits = DEFAULT_CSV_LIMITS;

export class JsonlReadError extends CsvReadError {
  constructor(key: string, detail?: string) {
    super(key, detail);
    this.name = "JsonlReadError";
  }
}

/** One JSON value as the cell shape the rest of the engine already understands. */
export function jsonlCell(value: unknown): RawCell {
  if (value === null || value === undefined) return { kind: "empty" };
  if (typeof value === "boolean") return { kind: "boolean", value };
  if (typeof value === "number") {
    // `raw` carries the digits as written. A `text` column holding a
    // 16-digit identifier recovers them from here rather than from `value`,
    // which has already lost precision past 2^53 — the same reason the XLSX
    // reader keeps it.
    return Number.isFinite(value)
      ? { kind: "number", value, format: "numeric", raw: String(value) }
      : { kind: "empty" };
  }
  if (typeof value === "string")
    return value === "" ? { kind: "empty" } : { kind: "text", text: value };
  // An object or an array in a cell. Not an error — the column's declared type
  // will refuse it by name, which is a better message than "line 12 is not
  // valid" — but it is carried as its JSON text so the refusal can quote it.
  return { kind: "text", text: JSON.stringify(value) };
}

/**
 * Read a JSONL buffer into a header row plus one row of cells per line.
 *
 * A blank line is skipped rather than refused: a file that ends with a newline
 * is the specification's own requirement, and treating the resulting empty
 * final line as a parse failure would refuse every correctly written file.
 */
export function readJsonl(
  buffer: Buffer,
  limits: JsonlLimits = DEFAULT_JSONL_LIMITS,
): { rowNumber: number; cells: RawCell[] }[] {
  const text = decodeCsv(buffer);
  const lines = text.split(/\r?\n/);

  const objects: { lineNumber: number; value: Record<string, unknown> }[] = [];
  const keys: string[] = [];
  const seen = new Set<string>();

  for (const [index, line] of lines.entries()) {
    if (line.trim() === "") continue;
    if (objects.length >= limits.maxRows) {
      // The CSV reader's key, because it is the CSV reader's limit and the
      // message names neither format: one condition, one sentence, one
      // translation to keep true.
      throw new JsonlReadError("transfer.import.csv.too_many_rows", String(limits.maxRows));
    }
    if (Buffer.byteLength(line, "utf8") > limits.maxCellBytes * 64) {
      // A single line is a whole row, so its bound is the cell bound times a
      // generous column count rather than the cell bound itself.
      throw new JsonlReadError("transfer.import.csv.cell_too_large", String(index + 1));
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      // The LINE NUMBER travels. "This file is not valid JSON" is unactionable
      // for a file of ten thousand lines.
      throw new JsonlReadError("transfer.import.file.jsonl_line_invalid", String(index + 1));
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new JsonlReadError("transfer.import.file.jsonl_line_not_object", String(index + 1));
    }

    const value = parsed as Record<string, unknown>;
    for (const key of Object.keys(value)) {
      if (!seen.has(key)) {
        seen.add(key);
        keys.push(key);
      }
    }
    objects.push({ lineNumber: index + 1, value });
  }

  if (objects.length === 0) throw new JsonlReadError("transfer.import.file.empty");

  // The synthetic header leads, numbered **0**, and every body row keeps the
  // FILE's own line number. A CSV's header occupies line 1 and its first record
  // is line 2; a JSONL file has no header line, so its first record IS line 1.
  // Numbering the synthetic row 1 would shift every reported line by one and
  // send an operator to the wrong place in their editor — and `parse-file.ts`
  // takes the header positionally (`grid[0]`) and never reads its number, so
  // there is nothing to trade against.
  return [
    { rowNumber: 0, cells: keys.map((key): RawCell => ({ kind: "text", text: key })) },
    ...objects.map((object) => ({
      rowNumber: object.lineNumber,
      cells: keys.map((key) => jsonlCell(object.value[key])),
    })),
  ];
}
