import { denutralise } from "../../lib/spreadsheet/index.js";
import { XlsxReadError, serialToDate, type RawCell } from "../../lib/spreadsheet/xlsx-reader.js";
import type { ImportCellError, ImportColumn, ImportValue } from "./types.js";

/**
 * One cell to one value, by the column's DECLARED type (M42 T42.2a AC3).
 *
 * This is where the milestone's central risk is answered. Excel's coercion is
 * the most common source of silent import corruption, and the defence is not a
 * cleverer guess — it is to stop guessing. The column says what it is; the cell
 * either is that or it is an error naming itself.
 *
 * ## Formula neutralisation runs in REVERSE here (D42.6)
 *
 * Every text value is passed through `denutralise` on the way in, and nothing
 * is neutralised. The apostrophe an export added to `-5` is removed, so what is
 * stored is what the operator meant; the export side puts it back on the way
 * out, which is where the attack actually lands — a formula is inert text in
 * this process and only becomes a formula on the machine of whoever opens the
 * file.
 *
 * D42.6 records that this reads as leaving T42.2f AC4 unmet if you match its
 * words rather than its purpose. AC4's purpose is "cannot propagate to an
 * exported file", and that is met in full by the egress guard. Storing an
 * apostrophe inside an operator's real company name to prevent an attack that
 * does not happen here would be data corruption dressed as security, and it
 * would break the lossless round trip T42.3d AC1 requires.
 */

/** What a cell is, before a type is applied — CSV gives text, XLSX gives more. */
export type SourceCell = RawCell | { kind: "csv"; text: string };

/** The text a cell would show, for an error that has to quote it back. */
export function cellText(cell: SourceCell): string {
  switch (cell.kind) {
    case "csv":
      return cell.text;
    case "text":
      return cell.text;
    case "number":
      return cell.raw;
    case "boolean":
      return cell.value ? "TRUE" : "FALSE";
    case "error":
      return cell.text;
    default:
      return "";
  }
}

/** True for a cell carrying nothing at all. */
function isBlank(cell: SourceCell): boolean {
  return cell.kind === "empty" || (cellText(cell).trim() === "" && cell.kind !== "boolean");
}

function fail(column: string, key: string, value: string): ImportCellError {
  return { column, key, value };
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const INTEGER = /^-?\d+$/;

/**
 * Coerce one cell. Returns the value, or the error that names why not.
 *
 * A blank cell is `null` for every type — "not supplied" is a value an importer
 * can act on, and it is the row validator's job to say whether null is allowed
 * here. Deciding that per column type would put a required-ness rule in the
 * type system where nobody would look for it.
 */
export function coerceCell(cell: SourceCell, column: ImportColumn): ImportValue | ImportCellError {
  if (isBlank(cell)) return null;

  // A spreadsheet error cell — #REF!, #DIV/0! — is never a value. Reading its
  // text as data is how `#N/A` becomes a product name.
  if (cell.kind === "error") {
    return fail(column.key, "transfer.import.cell.formula_error", cellText(cell));
  }

  const text = cellText(cell).trim();

  switch (column.type) {
    case "text":
      // The RAW digits for a numeric cell, never `String(value)`: a reference
      // of `9007199254740993` has already lost its last digit as a double, and
      // the file's own spelling is the only place it survives.
      return denutralise(cell.kind === "number" ? cell.raw : cellText(cell));

    case "integer":
    case "money": {
      // Money is minor units and therefore an integer, which is the whole of
      // T42.3c's round-trip contract: a decimal here means the file went
      // through something that reformatted it, and accepting `12.50` for
      // 1250 minor units would be a hundredfold error that looks reasonable.
      if (cell.kind === "number") {
        if (!Number.isInteger(cell.value)) {
          return fail(column.key, "transfer.import.cell.not_an_integer", text);
        }
        // From the raw digits, so a value past 2^53 is refused rather than
        // silently rounded to something near it.
        if (!INTEGER.test(cell.raw.trim())) {
          return fail(column.key, "transfer.import.cell.not_an_integer", cell.raw);
        }
        if (!Number.isSafeInteger(cell.value)) {
          return fail(column.key, "transfer.import.cell.number_too_large", cell.raw);
        }
        return cell.value;
      }
      if (!INTEGER.test(text)) {
        return fail(column.key, "transfer.import.cell.not_an_integer", text);
      }
      const parsed = Number(text);
      if (!Number.isSafeInteger(parsed)) {
        return fail(column.key, "transfer.import.cell.number_too_large", text);
      }
      return parsed;
    }

    case "number": {
      if (cell.kind === "number") return cell.value;
      // Deliberately strict: no thousands separators, no currency symbols, and
      // a decimal point rather than a comma. A locale-aware parse cannot tell
      // `1,234` (one thousand) from `1,234` (one and a bit) without knowing
      // which locale wrote the file, and it does not.
      if (!/^-?\d+(\.\d+)?$/.test(text)) {
        return fail(column.key, "transfer.import.cell.not_a_number", text);
      }
      return Number(text);
    }

    case "boolean": {
      if (cell.kind === "boolean") return cell.value;
      const lowered = text.toLowerCase();
      if (["true", "1", "yes", "y"].includes(lowered)) return true;
      if (["false", "0", "no", "n"].includes(lowered)) return false;
      return fail(column.key, "transfer.import.cell.not_a_boolean", text);
    }

    case "date": {
      if (cell.kind === "number") {
        // The binding this reader exists for. A date in a spreadsheet is a
        // number wearing a format, so the format has to SAY it is a date. A
        // plain number in a date column could be a serial or could be an
        // identifier somebody pasted into the wrong column, and picking one is
        // a guess with a plausible-looking wrong answer.
        if (cell.format !== "date") {
          return fail(
            column.key,
            cell.format === "unknown"
              ? "transfer.import.cell.unknown_date_format"
              : "transfer.import.cell.number_in_date_column",
            cell.raw,
          );
        }
        try {
          return serialToDate(cell.value);
        } catch (error) {
          if (error instanceof XlsxReadError) return fail(column.key, error.key, cell.raw);
          throw error;
        }
      }
      // ISO-8601 only, because that is what both writers emit and what an
      // unmodified round trip therefore hands back. `14/03/2026` is refused
      // rather than parsed: it is the 14th of March or it is invalid, and
      // `03/04/2026` is genuinely ambiguous between two real dates.
      const match = ISO_DATE.exec(text);
      if (!match) return fail(column.key, "transfer.import.cell.not_a_date", text);
      const [, year, month, day] = match;
      const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
      // Rejects 2026-02-30, which `Date.UTC` rolls forward into March rather
      // than refusing — the one place this parse could still silently invent a
      // value the operator did not write.
      if (
        date.getUTCFullYear() !== Number(year) ||
        date.getUTCMonth() !== Number(month) - 1 ||
        date.getUTCDate() !== Number(day)
      ) {
        return fail(column.key, "transfer.import.cell.not_a_date", text);
      }
      return date;
    }

    default:
      return fail(column.key, "transfer.import.cell.unsupported_type", text);
  }
}

/** True when a coercion returned an error rather than a value. */
export function isCellError(value: ImportValue | ImportCellError): value is ImportCellError {
  return typeof value === "object" && value !== null && "key" in value && "column" in value;
}
