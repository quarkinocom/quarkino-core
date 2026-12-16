import { describe, expect, it } from "vitest";
import { coerceCell, isCellError, type SourceCell } from "./coerce.js";
import type { ImportColumn } from "./types.js";

/**
 * Cell coercion by DECLARED type (M42 T42.2a AC3).
 *
 * The milestone's central risk, answered. Excel's helpfulness is the most
 * common source of silent import corruption, and every case below is one where
 * a helpful reader has a plausible wrong answer available to it.
 *
 * The assertions are deliberately paired: for each type, what it accepts AND
 * what it refuses. A coercion tested only on its happy path is a coercion whose
 * looseness nobody has measured, and looseness is the entire failure mode here.
 */

const column = (over: Partial<ImportColumn> = {}): ImportColumn => ({
  key: "value",
  label: "Value",
  type: "text",
  readOnly: false,
  ...over,
});

const csv = (text: string): SourceCell => ({ kind: "csv", text });
const num = (
  value: number,
  format: "general" | "numeric" | "date" | "unknown",
  raw?: string,
): SourceCell => ({
  kind: "number",
  value,
  format,
  raw: raw ?? String(value),
});

/** The error's key, or the value — so an assertion reads as one line. */
function keyOf(cell: SourceCell, col: ImportColumn) {
  const result = coerceCell(cell, col);
  return isCellError(result) ? result.key : result;
}

describe("text", () => {
  it("keeps a leading zero that a spreadsheet would eat", () => {
    expect(keyOf(csv("00123"), column())).toBe("00123");
  });

  it("recovers digits past 2^53 from the raw spelling, not the double", () => {
    // `Number("9007199254740993")` is 9007199254740992. Reading the parsed
    // value would silently change a product reference by one.
    // The VALUE is what a double holds — 9007199254740992, one less than the
    // file says — and `raw` is what the file actually spelled. Writing the
    // literal here would itself lose the digit, which is the defect in one line.
    expect(keyOf(num(9007199254740992, "general", "9007199254740993"), column())).toBe(
      "9007199254740993",
    );
  });

  it("REVERSES formula neutralisation rather than adding to it (D42.6)", () => {
    // `'-5` is what an export wrote for the value `-5`. Storing the apostrophe
    // would corrupt the operator's data and break the lossless round trip;
    // the export side puts the guard back on the way out, which is where the
    // attack actually lands.
    expect(keyOf(csv("'-5"), column())).toBe("-5");
    expect(keyOf(csv("'=SUM(A1)"), column())).toBe("=SUM(A1)");
    // An apostrophe the operator genuinely typed survives, because the escape
    // is exact rather than a blanket strip.
    expect(keyOf(csv("'Tis"), column())).toBe("'Tis");
  });
});

describe("integer and money", () => {
  const money = column({ type: "money", currencyKey: "currency" });

  it("accepts minor units as a whole number", () => {
    expect(keyOf(csv("1250"), money)).toBe(1250);
    expect(keyOf(num(1250, "general"), money)).toBe(1250);
    expect(keyOf(csv("-500"), money)).toBe(-500);
  });

  it("REFUSES a decimal, which is a hundredfold error waiting to happen", () => {
    // `12.50` for 1250 minor units is the mistake, and accepting it would
    // store twelve currency units instead of twelve and a half.
    expect(keyOf(csv("12.50"), money)).toBe("transfer.import.cell.not_an_integer");
    expect(keyOf(num(12.5, "general"), money)).toBe("transfer.import.cell.not_an_integer");
  });

  it("refuses thousands separators and currency symbols rather than stripping them", () => {
    expect(keyOf(csv("1,250"), money)).toBe("transfer.import.cell.not_an_integer");
    expect(keyOf(csv("€1250"), money)).toBe("transfer.import.cell.not_an_integer");
  });

  it("refuses an integer too large to hold exactly", () => {
    expect(keyOf(csv("9007199254740993"), column({ type: "integer" }))).toBe(
      "transfer.import.cell.number_too_large",
    );
  });
});

describe("number", () => {
  it("accepts a plain decimal with a point", () => {
    expect(keyOf(csv("1234.56"), column({ type: "number" }))).toBe(1234.56);
  });

  it("refuses a comma decimal, because it cannot know which locale wrote it", () => {
    // `1,234` is one thousand two hundred and thirty-four in one locale and
    // one-point-something in another. There is no correct guess.
    expect(keyOf(csv("1,234"), column({ type: "number" }))).toBe(
      "transfer.import.cell.not_a_number",
    );
  });
});

describe("date", () => {
  const date = column({ type: "date" });

  it("accepts ISO-8601, which is what both writers emit", () => {
    expect(keyOf(csv("2026-03-14"), date)).toEqual(new Date("2026-03-14T00:00:00.000Z"));
  });

  it("accepts a real date CELL, by its number format", () => {
    expect(keyOf(num(46095, "date"), date)).toEqual(new Date("2026-03-14T00:00:00.000Z"));
  });

  it("REFUSES a plain number in a date column", () => {
    // It could be a serial. It could be an identifier pasted into the wrong
    // column. Choosing produces a date that looks entirely reasonable.
    expect(keyOf(num(46095, "general"), date)).toBe("transfer.import.cell.number_in_date_column");
  });

  it("REFUSES a number whose format code we cannot classify", () => {
    // The binding: an unrecognised number format on a date cell is a refusal,
    // never a guess.
    expect(keyOf(num(46095, "unknown"), date)).toBe("transfer.import.cell.unknown_date_format");
  });

  it("refuses an ambiguous day-first or month-first date", () => {
    // `03/04/2026` is two different real dates depending on where it was
    // typed, and both are plausible.
    expect(keyOf(csv("03/04/2026"), date)).toBe("transfer.import.cell.not_a_date");
    expect(keyOf(csv("14/03/2026"), date)).toBe("transfer.import.cell.not_a_date");
  });

  it("refuses a date that does not exist rather than rolling it forward", () => {
    // `Date.UTC(2026, 1, 30)` is the 2nd of March, silently. This is the last
    // place the parse could still invent a value nobody wrote.
    expect(keyOf(csv("2026-02-30"), date)).toBe("transfer.import.cell.not_a_date");
  });
});

describe("boolean and blanks", () => {
  it("accepts the spellings a spreadsheet produces", () => {
    const bool = column({ type: "boolean" });
    expect(keyOf(csv("TRUE"), bool)).toBe(true);
    expect(keyOf(csv("no"), bool)).toBe(false);
    expect(keyOf({ kind: "boolean", value: true }, bool)).toBe(true);
    expect(keyOf(csv("maybe"), bool)).toBe("transfer.import.cell.not_a_boolean");
  });

  it("reads a blank cell as null for every type, leaving required-ness to the validator", () => {
    for (const type of ["text", "integer", "number", "boolean", "date"] as const) {
      expect(keyOf(csv("  "), column({ type })), type).toBeNull();
      expect(keyOf({ kind: "empty" }, column({ type })), type).toBeNull();
    }
  });

  it("refuses a spreadsheet error cell rather than reading its text as data", () => {
    // `#N/A` is not a product name.
    expect(keyOf({ kind: "error", text: "#N/A" }, column())).toBe(
      "transfer.import.cell.formula_error",
    );
  });

  it("carries the operator's offending value back, which an export error must NOT", () => {
    // The inverted rule (D42.5): an import error quotes what the operator
    // supplied thirty seconds ago, because a report that will not say which
    // value failed cannot be corrected.
    const result = coerceCell(csv("twelve"), column({ type: "integer" }));
    expect(isCellError(result)).toBe(true);
    expect(result).toMatchObject({ column: "value", value: "twelve" });
  });
});
