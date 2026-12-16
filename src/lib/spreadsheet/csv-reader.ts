/**
 * Reading CSV, with the encoding decided rather than assumed (M42 T42.2a AC2).
 *
 * The mirror of `csv-writer.ts`, and it inherits the same rule as the XLSX
 * reader: **decode what the bytes actually say, or refuse — never produce
 * mojibake.** A file that decodes to `Ã©` where the operator typed `é` is worse
 * than a refusal, because it imports successfully and the damage is only found
 * when somebody reads a customer's name back.
 *
 * ## What is detected, and what is deliberately not guessed
 *
 * A byte-order mark is a DECLARATION and is honoured: UTF-8, UTF-16LE and
 * UTF-16BE. Excel's own "CSV UTF-8" writes one, and so does `csv-writer.ts`, so
 * the round trip that matters most is unambiguous by construction.
 *
 * Without a BOM the file is decoded as strict UTF-8. If those bytes are not
 * valid UTF-8, this refuses instead of falling back to Windows-1252 — because
 * that fallback ALWAYS succeeds. Every byte sequence is valid Windows-1252, so
 * a heuristic can never report failure; it can only silently pick wrong. An
 * operator told "this file is not UTF-8, save it as CSV UTF-8" fixes it in
 * seconds. An operator handed mojibake finds out later, from a customer.
 */

export class CsvReadError extends Error {
  constructor(
    readonly key: string,
    readonly detail?: string,
  ) {
    super(detail ? `${key}: ${detail}` : key);
    this.name = "CsvReadError";
  }
}

/** Bounds a CSV is parsed under — refusals, matching the ZIP reader's shape. */
export interface CsvLimits {
  maxCellBytes: number;
  maxRows: number;
}

export const DEFAULT_CSV_LIMITS: CsvLimits = {
  // T42.2f AC3: an enormous single cell is rejected rather than buffered. The
  // bound is per FIELD, checked as it accumulates, so a one-gigabyte quoted
  // field never reaches memory in full.
  maxCellBytes: 64 * 1024,
  maxRows: 1_000_000,
};

/** Decode a buffer to text, honouring a BOM and refusing what cannot be read. */
export function decodeCsv(buffer: Buffer): string {
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return decodeStrict(buffer.subarray(3), "utf-8");
  }
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return decodeStrict(buffer.subarray(2), "utf-16le");
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    return decodeStrict(buffer.subarray(2), "utf-16be");
  }
  return decodeStrict(buffer, "utf-8");
}

function decodeStrict(bytes: Buffer, encoding: string): string {
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    // Deliberately no byte offset in the detail: it would be the first INVALID
    // byte, which is rarely where the author's problem is, and a number that
    // points at the wrong place is worse than no number.
    throw new CsvReadError("transfer.import.csv.encoding_not_utf8", encoding);
  }
}

/**
 * Parse CSV into rows of raw strings — RFC 4180, with the quirks that matter.
 *
 * Quoted fields may contain the delimiter, CR, LF and doubled quotes. A lone CR
 * ends a record, because a file saved by classic Mac software uses it alone and
 * treating it as data merges every row into one.
 */
export function parseCsv(text: string, limits: CsvLimits = DEFAULT_CSV_LIMITS): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let index = 0;

  const endField = () => {
    if (field.length > limits.maxCellBytes) {
      throw new CsvReadError("transfer.import.csv.cell_too_large", String(rows.length + 1));
    }
    row.push(field);
    field = "";
  };
  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
    if (rows.length > limits.maxRows) {
      throw new CsvReadError("transfer.import.csv.too_many_rows", String(limits.maxRows));
    }
  };

  while (index < text.length) {
    const char = text[index]!;

    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 2;
          continue;
        }
        quoted = false;
        index += 1;
        continue;
      }
      field += char;
      index += 1;
      continue;
    }

    if (char === '"' && field.length === 0) {
      quoted = true;
      index += 1;
      continue;
    }
    if (char === ",") {
      endField();
      index += 1;
      continue;
    }
    if (char === "\r") {
      endRow();
      // CRLF is one terminator, not two.
      index += text[index + 1] === "\n" ? 2 : 1;
      continue;
    }
    if (char === "\n") {
      endRow();
      index += 1;
      continue;
    }
    field += char;
    index += 1;
  }

  // A trailing newline ends the last record rather than starting an empty one;
  // anything else still in hand is a final row without a terminator.
  if (field.length > 0 || row.length > 0) endRow();

  // An unterminated quote means the file is truncated or the quoting is wrong,
  // and either way the rows after it are not what the author meant.
  if (quoted) throw new CsvReadError("transfer.import.csv.unterminated_quote");

  return rows;
}

/** Decode and parse in one step. */
export function readCsv(buffer: Buffer, limits: CsvLimits = DEFAULT_CSV_LIMITS): string[][] {
  return parseCsv(decodeCsv(buffer), limits);
}
