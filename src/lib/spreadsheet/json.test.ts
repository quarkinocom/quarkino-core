import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { CsvReadError } from "./csv-reader.js";
import {
  createSpreadsheetWriter,
  jsonValue,
  type SpreadsheetCell,
  type WriterColumn,
} from "./index.js";
import { JsonlReadError, jsonlCell, readJsonl } from "./jsonl-reader.js";
import { UTF8_BOM } from "./csv-writer.js";

/**
 * The two JSON writers and the JSONL reader (M57 T57.6, #377).
 *
 * ## What is actually being asserted here
 *
 * `writers.test.ts` asserts that CSV and XLSX carry the same VALUES. This file
 * asserts the thing those two cannot: that a value keeps its TYPE. A
 * spreadsheet has one cell type and a reader guesses; JSON states it. So every
 * case below is a value a spreadsheet would have silently changed — `007`, a
 * 15-digit identifier, a date, a boolean — checked to come back as what the
 * exporter declared it to be.
 *
 * ## The comparison against CSV is the point of AC1, and it is asymmetric
 *
 * The two formats must agree on the VALUE and are allowed to disagree on the
 * encoding, which is the same property `index.ts` states for CSV and XLSX. The
 * one place they genuinely differ is the formula guard: a CSV cell beginning
 * `=` is prefixed with an apostrophe because a spreadsheet would execute it,
 * and a JSON string is never executed by anything. Neutralising it in JSON
 * would corrupt the value in the format that exists to preserve it, so the
 * asymmetry is asserted deliberately rather than tolerated.
 */

const DIRECTORY = mkdtempSync(join(tmpdir(), "m57-json-"));
afterAll(() => rmSync(DIRECTORY, { recursive: true, force: true }));

/**
 * One column per type the writers decide differently, and a header whose
 * labels deliberately do NOT match the keys — an object keyed by label would
 * make the file depend on the operator's language, so the test has to be able
 * to tell the two apart.
 */
const COLUMNS: WriterColumn[] = [
  { key: "reference", type: "text" },
  { key: "amountMinor", type: "money" },
  { key: "quantity", type: "integer" },
  { key: "ratio", type: "number" },
  { key: "publishedAt", type: "date" },
  { key: "enabled", type: "boolean" },
  { key: "note", type: "text" },
];
const HEADER = [
  "Reference",
  "Amount (minor)",
  "Quantity",
  "Ratio",
  "Published at",
  "Enabled",
  "Note",
];

/** The row every type assertion below reads. */
const SAMPLE: SpreadsheetCell[] = [
  "007",
  1250,
  999999777555335,
  1.5,
  new Date("2026-03-14T00:00:00.000Z"),
  true,
  null,
];

let counter = 0;

async function write(
  format: "csv" | "xlsx" | "jsonl" | "json",
  rows: SpreadsheetCell[][],
  columns: readonly WriterColumn[] = COLUMNS,
): Promise<string> {
  counter += 1;
  const path = join(DIRECTORY, `sample-${counter}.${format}`);
  const writer = createSpreadsheetWriter(format, path, "Sample", columns);
  await writer.row(HEADER);
  for (const row of rows) await writer.row(row);
  await writer.finish();
  return path;
}

/** The JSONL file's lines, parsed. */
async function jsonlObjects(rows: SpreadsheetCell[][]): Promise<Record<string, unknown>[]> {
  const text = readFileSync(await write("jsonl", rows), "utf8");
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** The single object a one-row JSONL export produces. */
async function oneJsonl(row: SpreadsheetCell[]): Promise<Record<string, unknown>> {
  return (await jsonlObjects([row]))[0]!;
}

/** A CSV cell, read back with a minimal reader — enough for the values here. */
function csvCell(path: string, rowIndex: number, columnIndex: number): string {
  let text = readFileSync(path, "utf8");
  if (text.startsWith(UTF8_BOM)) text = text.slice(UTF8_BOM.length);
  const row = text.split("\r\n")[rowIndex] ?? "";
  return (row.split(",")[columnIndex] ?? "").replace(/^"|"$/g, "").replaceAll('""', '"');
}

describe("the writers agree on the value and differ only in encoding (AC1)", () => {
  it("carries every cell of one row through CSV and JSONL alike", async () => {
    const csv = readFileSync(await write("csv", [SAMPLE]), "utf8");
    const object = await oneJsonl(SAMPLE);

    // Same values, stated in each format's own vocabulary: CSV has only text,
    // JSONL has the declared type. Compared as text on both sides so the
    // assertion is about the VALUE and not about the representation.
    expect(csvCell(await write("csv", [SAMPLE]), 1, 0)).toBe("007");
    expect(String(object["reference"])).toBe("007");
    expect(String(object["amountMinor"])).toBe("1250");
    expect(csv).toContain("1250");
    expect(String(object["quantity"])).toBe("999999777555335");
    expect(csv).toContain("999999777555335");
  });

  it("writes one object per record and nothing for the header (AC8)", async () => {
    const rows = [SAMPLE, SAMPLE, SAMPLE];
    expect(await jsonlObjects(rows)).toHaveLength(rows.length);
  });

  it("keys objects by column KEY, never by the header label", async () => {
    const object = await oneJsonl(SAMPLE);
    expect(Object.keys(object)).toEqual(COLUMNS.map((column) => column.key));
    // The labels are in the header row that was handed in and discarded. If
    // they ever appear as keys the file has become language-dependent.
    for (const label of HEADER) expect(object).not.toHaveProperty(label);
  });
});

describe("a value keeps the type its column declared", () => {
  it("keeps a text cell of digits as a STRING — the AC this format exists for (AC2)", async () => {
    const object = await oneJsonl(SAMPLE);
    expect(object["reference"]).toBe("007");
    expect(typeof object["reference"]).toBe("string");
  });

  it("round-trips 007 back out of the JSONL reader unchanged (AC2)", async () => {
    // The whole claim, end to end: written as a string, read back as a text
    // cell carrying the same three characters. A spreadsheet reader is allowed
    // to fail this and does — which is why the format was added.
    const path = await write("jsonl", [SAMPLE]);
    const grid = readJsonl(readFileSync(path));
    expect(grid[1]!.cells[0]).toEqual({ kind: "text", text: "007" });
  });

  it("writes money as a JSON number of integer minor units (AC3)", async () => {
    const object = await oneJsonl(SAMPLE);
    expect(object["amountMinor"]).toBe(1250);
    expect(typeof object["amountMinor"]).toBe("number");
    // Minor units, so no decimal point reaches the file at all — a `12.5`
    // here would be the misreading T42.3c's round-trip contract prevents.
    expect(readFileSync(await write("jsonl", [SAMPLE]), "utf8")).not.toContain("12.5");
  });

  it("carries a 15-digit integer exactly (AC4)", async () => {
    const object = await oneJsonl(SAMPLE);
    expect(object["quantity"]).toBe(999999777555335);
    // Asserted on the BYTES too: a value that survives `JSON.parse` in this
    // process could still have been written in exponent form.
    expect(readFileSync(await write("jsonl", [SAMPLE]), "utf8")).toContain("999999777555335");
  });

  it("round-trips a 15-digit integer back through the reader (AC4)", async () => {
    const grid = readJsonl(readFileSync(await write("jsonl", [SAMPLE])));
    expect(grid[1]!.cells[2]).toMatchObject({ kind: "number", raw: "999999777555335" });
  });

  it("writes a date as an ISO-8601 STRING, never a number (AC5)", async () => {
    const object = await oneJsonl(SAMPLE);
    expect(object["publishedAt"]).toBe("2026-03-14T00:00:00.000Z");
    expect(typeof object["publishedAt"]).toBe("string");
  });

  it('writes a boolean as true/false, not "TRUE" (AC6)', async () => {
    const object = await oneJsonl(SAMPLE);
    expect(object["enabled"]).toBe(true);
    expect(readFileSync(await write("jsonl", [SAMPLE]), "utf8")).not.toContain("TRUE");
  });

  it("writes a blank cell as null, and reads null back as empty (AC7)", async () => {
    const object = await oneJsonl(SAMPLE);
    expect(object["note"]).toBeNull();

    // The half that matters: re-importing must clear the value rather than
    // storing the four characters `null`.
    const grid = readJsonl(readFileSync(await write("jsonl", [SAMPLE])));
    expect(grid[1]!.cells[6]).toEqual({ kind: "empty" });
  });

  it("does not neutralise a formula in JSON, and still does in CSV", async () => {
    // A JSON string is never interpreted as a formula by anything, so guarding
    // it would corrupt the value in the one format that exists to preserve it.
    const row: SpreadsheetCell[] = ["=cmd|'/c calc'!A0", 0, 0, 0, null, false, null];
    expect((await oneJsonl(row))["reference"]).toBe("=cmd|'/c calc'!A0");
    expect(csvCell(await write("csv", [row]), 1, 0)).toBe("'=cmd|'/c calc'!A0");
  });

  it("refuses to guess: an unrecognised column type stays a string", () => {
    // The default branch. A column type nobody has taught the writer about
    // must not silently become a number for a value the exporter called text.
    expect(jsonValue("00123", { key: "reference", type: "somethingNew" })).toBe("00123");
    expect(jsonValue(1250, { key: "reference", type: "somethingNew" })).toBe("1250");
  });
});

describe("the JSONL file's three rules (AC8)", () => {
  it("ends with a newline", async () => {
    expect(readFileSync(await write("jsonl", [SAMPLE, SAMPLE]), "utf8").endsWith("\n")).toBe(true);
  });

  it("has NO BOM — the opposite of the CSV writer, and for the opposite reason", async () => {
    // A BOM is what makes Excel read a CSV as UTF-8. It is also what makes the
    // first line of a JSONL file fail `JSON.parse` in every strict reader.
    const bytes = readFileSync(await write("jsonl", [SAMPLE]));
    expect(bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(false);
    expect(bytes[0]).toBe("{".charCodeAt(0));
  });

  it("is UTF-8, and every line parses as an object", async () => {
    const row: SpreadsheetCell[] = ["Ünïcödé — فارسی", 0, 0, 0, null, false, null];
    const text = readFileSync(await write("jsonl", [row]), "utf8");
    for (const line of text.split("\n").filter(Boolean)) {
      const parsed: unknown = JSON.parse(line);
      expect(typeof parsed).toBe("object");
      expect(Array.isArray(parsed)).toBe(false);
    }
    expect((await oneJsonl(row))["reference"]).toBe("Ünïcödé — فارسی");
  });
});

describe("the JSON array is streamed, not assembled (AC10)", () => {
  it("opens with [ and closes with ], one object per row", async () => {
    const text = readFileSync(await write("json", [SAMPLE, SAMPLE]), "utf8");
    expect(text.startsWith("[")).toBe(true);
    expect(text.trimEnd().endsWith("]")).toBe(true);
    const parsed = JSON.parse(text) as unknown[];
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toMatchObject({ reference: "007", amountMinor: 1250 });
  });

  it("writes [] for an export with a header and no rows", async () => {
    const text = readFileSync(await write("json", []), "utf8");
    expect(JSON.parse(text)).toEqual([]);
  });

  it("carries the same objects as the JSONL of the same rows", async () => {
    const array = JSON.parse(readFileSync(await write("json", [SAMPLE]), "utf8")) as unknown[];
    expect(array).toEqual(await jsonlObjects([SAMPLE]));
  });
});

describe("reading JSONL back", () => {
  const line = (object: Record<string, unknown>) => `${JSON.stringify(object)}\n`;

  it("emits a synthetic header of KEYS, numbered 0, and body rows by file line", () => {
    const grid = readJsonl(Buffer.from(line({ a: 1 }) + line({ a: 2 })));
    expect(grid[0]).toMatchObject({ rowNumber: 0 });
    // Line 1 of the file reports as row 1. A JSONL file has no header line, so
    // numbering the synthetic row 1 would send an operator one line wrong.
    expect(grid[1]!.rowNumber).toBe(1);
    expect(grid[2]!.rowNumber).toBe(2);
  });

  it("takes the UNION of keys, not the first line's", () => {
    // JSONL does not require every object to carry every key. A file whose
    // first row omits an optional column must not drop it for every later row.
    const grid = readJsonl(Buffer.from(line({ a: 1 }) + line({ a: 2, b: "x" })));
    expect(grid[0]!.cells.map((cell) => (cell as { text: string }).text)).toEqual(["a", "b"]);
    expect(grid[1]!.cells[1]).toEqual({ kind: "empty" });
    expect(grid[2]!.cells[1]).toEqual({ kind: "text", text: "x" });
  });

  it("skips a blank line rather than refusing the file", () => {
    // The specification requires a trailing newline, so treating the empty
    // final line as a parse failure would refuse every correct file.
    expect(readJsonl(Buffer.from(`${line({ a: 1 })}\n${line({ a: 2 })}`))).toHaveLength(3);
  });

  it("honours a BOM on the way in even though the writer never emits one", () => {
    const grid = readJsonl(
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(line({ a: 1 }))]),
    );
    expect(grid[0]!.cells[0]).toEqual({ kind: "text", text: "a" });
  });

  it.each([
    ["an array", "[1,2,3]"],
    ["a string", '"a string"'],
    ["null", "null"],
    ["a number", "42"],
    ["true", "true"],
  ])("refuses a line that is %s — a row is an object (AC13)", (_label, body) => {
    // Asserted on the KEY, not on a sentence: a caller reading an English
    // fallback for a key no catalogue carries would pass a copied string.
    expect(() => readJsonl(Buffer.from(`${body}\n`))).toThrow(
      expect.objectContaining({ key: "transfer.import.file.jsonl_line_not_object" }),
    );
  });

  it("names the LINE NUMBER of a line that is not valid JSON", () => {
    let thrown: unknown;
    try {
      readJsonl(Buffer.from(`${line({ a: 1 })}{"a":\n${line({ a: 3 })}`));
    } catch (error) {
      thrown = error;
    }
    // "This file is not valid JSON" is unactionable for ten thousand lines.
    expect(thrown).toMatchObject({
      key: "transfer.import.file.jsonl_line_invalid",
      detail: "2",
    });
  });

  it("is caught as a CsvReadError, so parse-file's one catch still covers it", () => {
    // `JsonlReadError extends CsvReadError` deliberately: `readGrid` catches
    // `CsvReadError | XlsxReadError` and re-labels the key. A third error type
    // would escape that catch and surface as a 500.
    const error = new JsonlReadError("transfer.import.file.empty");
    expect(error).toBeInstanceOf(CsvReadError);
  });

  it("refuses an empty file", () => {
    expect(() => readJsonl(Buffer.from("\n\n"))).toThrow(
      expect.objectContaining({ key: "transfer.import.file.empty" }),
    );
  });

  it("refuses a single enormous line BEFORE parsing it (AC12)", () => {
    // The bound is a line's bytes, checked before `JSON.parse` is reached —
    // the same posture `csv-reader.ts` takes, and the reason it has limits.
    const huge = `{"a":"${"x".repeat(5 * 1024 * 1024)}"}\n`;
    expect(() => readJsonl(Buffer.from(huge))).toThrow(
      expect.objectContaining({ key: "transfer.import.csv.cell_too_large" }),
    );
  });

  it("refuses a file with more rows than the limit allows", () => {
    const many = Array.from({ length: 5 }, (_, index) => line({ a: index })).join("");
    expect(() => readJsonl(Buffer.from(many), { maxCellBytes: 64 * 1024, maxRows: 3 })).toThrow(
      expect.objectContaining({ key: "transfer.import.csv.too_many_rows" }),
    );
  });
});

describe("a hostile key is carried, never assigned (AC14)", () => {
  it.each(["__proto__", "constructor", "prototype"])(
    "reads %s as an ordinary header cell and leaves Object.prototype alone",
    (key) => {
      const grid = readJsonl(Buffer.from(`${JSON.stringify({ [key]: "polluted", a: 1 })}\n`));

      // It arrives as a header cell — a name, in a list, that `mapHeader` will
      // then fail to match and report under `extraColumns`. It is never used
      // as an assignment target anywhere on this path.
      const headers = grid[0]!.cells.map((cell) => (cell as { text: string }).text);
      expect(headers).toContain(key);

      // And nothing was polluted. Asserted rather than assumed, because
      // `JSON.parse` creating `__proto__` as an OWN property is the exact
      // detail that makes this safe, and a refactor to a hand-rolled parser
      // or an object spread would quietly stop being.
      expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
      expect(Object.prototype).not.toHaveProperty("polluted");
    },
  );

  it("carries an object-valued cell as its JSON text rather than refusing the line", () => {
    // Not an error here: the column's declared type refuses it by name, which
    // is a better message than "line 12 is not valid".
    expect(jsonlCell({ nested: true })).toEqual({ kind: "text", text: '{"nested":true}' });
    expect(jsonlCell([1, 2])).toEqual({ kind: "text", text: "[1,2]" });
  });
});
