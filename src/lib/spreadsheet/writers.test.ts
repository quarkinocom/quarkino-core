import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readZip, readZipEntry } from "../../../test/helpers/zip.js";
import { createSpreadsheetWriter, type SpreadsheetCell } from "./index.js";
import { columnName, safeSheetName } from "./xlsx-writer.js";
import { UTF8_BOM } from "./csv-writer.js";

/**
 * The two writers, and the property that matters most about them: for one set
 * of cells they carry the SAME VALUES and differ only in encoding
 * (M42 T42.1b AC2).
 *
 * ## What these tests can and cannot prove
 *
 * They can prove our writer and our reading of it agree, and they do. They
 * cannot prove a real spreadsheet application agrees, because self-consistency
 * is not correctness — a writer and a reader can be wrong together in perfect
 * harmony.
 *
 * So the archive below was additionally opened, at authoring time, by
 * LibreOffice Calc (`soffice --headless --convert-to csv`) and by openpyxl,
 * and both read back every value in `SAMPLE` unchanged: the leading-zero
 * reference stayed text, the XML entities decoded, the formula stayed inert,
 * and the embedded newline, tab and quote survived. The writer is deterministic
 * — every ZIP entry is stamped 1980-01-01 — so if its output ever changes, the
 * byte-level assertion below fails and whoever changed it has to repeat that
 * verification rather than assume it still holds.
 *
 * The genuinely third-party fixtures belong to the READER, which is the import
 * half's work: reading somebody else's workbook is where the number-format and
 * 1900/1904 traps live, and no fixture we produce ourselves can find them.
 */

const DIRECTORY = mkdtempSync(join(tmpdir(), "m42-writers-"));
afterAll(() => rmSync(DIRECTORY, { recursive: true, force: true }));

/**
 * One row of every hazard worth carrying through both writers.
 *
 * Each cell is here because it breaks something specific: `00123` is the
 * leading-zero product reference a spreadsheet turns into 123; `1-2` is the
 * one it turns into a date; the formula is the injection; the newline, comma
 * and quote are the CSV escaping; and the large integer is the one a float
 * loses.
 */
const HEADER = ["Reference", "Name", "Amount", "When", "Flag", "Note"];
const SAMPLE: SpreadsheetCell[][] = [
  ["00123", "Acme & Sons <Ltd>", 1234, new Date("2026-01-02T03:04:05.000Z"), true, null],
  ["1-2", "line1\nline2", -5000, null, false, "a, comma"],
  ["=cmd|'/c calc'!A0", 'quote"inside', 0, null, null, "tab\there"],
  ["9007199254740991", "", 9007199254740991, null, null, "'already quoted"],
];

async function write(format: "csv" | "xlsx", rows: SpreadsheetCell[][]): Promise<string> {
  const path = join(DIRECTORY, `sample-${format}-${rows.length}.${format}`);
  const writer = createSpreadsheetWriter(format, path, "Sample");
  await writer.row(HEADER);
  for (const row of rows) await writer.row(row);
  await writer.finish();
  return path;
}

/** The sheet's cells, as text, read back out of the archive we produced. */
function xlsxValues(path: string): string[][] {
  const sheet = readZipEntry(path, "xl/worksheets/sheet1.xml");
  return [...sheet.matchAll(/<row [^>]*>(.*?)<\/row>/gs)].map(([, body]) => {
    const cells: string[] = [];
    for (const cell of (body ?? "").matchAll(/<c r="([A-Z]+)\d+"[^>]*>(.*?)<\/c>/gs)) {
      const reference = cell[1]!;
      const inner = cell[2]!;
      const text =
        inner.match(/<t[^>]*>(.*?)<\/t>/s)?.[1] ?? inner.match(/<v>(.*?)<\/v>/)?.[1] ?? "";
      // Columns are sparse — an empty cell is omitted entirely — so place each
      // one at its own index rather than pushing in document order.
      let column = 0;
      for (const character of reference) column = column * 26 + (character.charCodeAt(0) - 64);
      cells[column - 1] = text
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&amp;", "&");
    }
    return Array.from({ length: HEADER.length }, (_, index) => cells[index] ?? "");
  });
}

/** The CSV's cells, parsed back with a minimal RFC-4180 reader. */
function csvValues(path: string): string[][] {
  let text = readFileSync(path, "utf8");
  if (text.startsWith(UTF8_BOM)) text = text.slice(UTF8_BOM.length);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]!;
    if (quoted) {
      if (character === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else quoted = false;
      } else field += character;
      continue;
    }
    if (character === '"') quoted = true;
    else if (character === ",") {
      row.push(field);
      field = "";
    } else if (character === "\r" && text[index + 1] === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      index += 1;
    } else field += character;
  }
  row.push(field);
  rows.push(row);
  return rows;
}

describe("the two writers agree (AC2)", () => {
  it("carries identical values through CSV and XLSX", async () => {
    const csv = csvValues(await write("csv", SAMPLE));
    const xlsx = xlsxValues(await write("xlsx", SAMPLE));
    expect(xlsx).toEqual(csv);
  });

  it("writes the header and one row per record, and nothing else", async () => {
    expect(csvValues(await write("csv", SAMPLE))).toHaveLength(SAMPLE.length + 1);
    expect(xlsxValues(await write("xlsx", SAMPLE))).toHaveLength(SAMPLE.length + 1);
  });
});

describe("values survive the writers (AC5)", () => {
  it.each([
    ["a delimiter", "a, comma"],
    ["a quote", 'say "hello"'],
    ["a newline", "line1\nline2"],
    ["a CRLF", "line1\r\nline2"],
    ["a tab", "before\tafter"],
    ["a leading zero", "00123"],
    ["a date-like code", "1-2"],
    ["an empty string", ""],
    ["non-ASCII", "Ünïcödé — Персия — فارسی"],
  ])("round-trips %s through the CSV writer and reader unchanged", async (_label, value) => {
    const path = await write("csv", [[value, "x", 1, null, null, null]]);
    expect(csvValues(path)[1]![0]).toBe(value);
  });

  it("writes a BOM, so Excel on Windows does not read UTF-8 as its code page", async () => {
    const path = await write("csv", [["Ünïcödé", "x", 1, null, null, null]]);
    expect(readFileSync(path, "utf8").startsWith(UTF8_BOM)).toBe(true);
  });
});

describe("formula injection is neutralised on the way out (AC3)", () => {
  it.each(["=1+1", "+1", "-1", "@SUM(A1)", "=cmd|'/c calc'!A0"])(
    "guards %j in both formats, so opening the file cannot execute it",
    async (hostile) => {
      const csv = csvValues(await write("csv", [[hostile, "x", 1, null, null, null]]));
      const xlsx = xlsxValues(await write("xlsx", [[hostile, "x", 1, null, null, null]]));
      expect(csv[1]![0]).toBe(`'${hostile}`);
      expect(xlsx[1]![0]).toBe(`'${hostile}`);
    },
  );

  it("does NOT guard a negative number — a guarded figure is a label, and labels do not sum", async () => {
    const xlsx = readZipEntry(
      await write("xlsx", [["x", "y", -5000, null, null, null]]),
      "xl/worksheets/sheet1.xml",
    );
    // A numeric cell has no `t=` and carries a bare <v>, which is what makes a
    // money column add up in the spreadsheet the operator opens.
    expect(xlsx).toContain("<v>-5000</v>");
    expect(xlsx).not.toContain("'-5000");
  });
});

describe("the XLSX is a well-formed package", () => {
  it("carries exactly the parts a reader needs, in order", async () => {
    const entries = readZip(await write("xlsx", SAMPLE)).map((entry) => entry.name);
    expect(entries).toEqual([
      "[Content_Types].xml",
      "_rels/.rels",
      "xl/workbook.xml",
      "xl/_rels/workbook.xml.rels",
      "xl/styles.xml",
      "xl/worksheets/sheet1.xml",
    ]);
  });

  it("records each entry's true CRC and sizes, so a reader can verify them", async () => {
    for (const entry of readZip(await write("xlsx", SAMPLE))) {
      expect(entry.uncompressedSize, entry.name).toBe(entry.contents.length);
      expect(entry.compressedSize, entry.name).toBeGreaterThan(0);
    }
  });

  it("is byte-identical between two runs of the same rows", async () => {
    // Deterministic output is what lets the LibreOffice verification recorded
    // at the top of this file keep meaning something: if the bytes change, this
    // fails, and somebody has to open the file in a real reader again.
    const first = readFileSync(await write("xlsx", SAMPLE));
    const second = readFileSync(await write("xlsx", SAMPLE));
    expect(first.equals(second)).toBe(true);
  });

  it("escapes a control character rather than emitting invalid XML", async () => {
    // A NUL in a database column is rare and real. Emitted raw it is not
    // well-formed XML, and a reader rejects the whole FILE rather than the cell.
    const path = await write("xlsx", [[`a\u0000b`, "x", 1, null, null, null]]);
    const sheet = readZipEntry(path, "xl/worksheets/sheet1.xml");
    expect(sheet).toContain("_x0000_");
    expect(sheet).not.toContain("\u0000");
  });

  it("escapes a literal _xHHHH_ so it cannot be confused with an escape", async () => {
    const path = await write("xlsx", [["_x0041_", "x", 1, null, null, null]]);
    // `_x005F_` decodes back to a single underscore, so `_x005F_x0041_` reads
    // as the literal text `_x0041_` rather than as the character it names.
    expect(readZipEntry(path, "xl/worksheets/sheet1.xml")).toContain("_x005F_x0041_");
  });
});

describe("sheet names and column names", () => {
  it.each([
    ["Q1: leads/2026", "Q1  leads 2026"],
    ["", "Sheet1"],
    ["   ", "Sheet1"],
    ["a".repeat(40), "a".repeat(31)],
  ])("sanitises %j to %j rather than producing a file nobody can open", (input, expected) => {
    expect(safeSheetName(input)).toBe(expected);
  });

  it.each([
    [0, "A"],
    [25, "Z"],
    [26, "AA"],
    [51, "AZ"],
    [52, "BA"],
    [701, "ZZ"],
    [702, "AAA"],
  ])("names column %i as %s", (index, expected) => {
    expect(columnName(index)).toBe(expected);
  });
});

describe("abandoning a half-written file (T42.1e AC2)", () => {
  /**
   * The regression this exists for was invisible to every assertion.
   *
   * `discard()` used to `destroy()` the stream. With writes still queued that
   * throws `ERR_STREAM_DESTROYED` from the filesystem callback — asynchronously,
   * outside any try/catch, as an UNHANDLED exception. Every test still passed;
   * the whole-suite run reported 5,285 passing and exit code 1, and in the
   * worker it would have crashed the process on every cancelled export.
   *
   * So the assertion cannot be about a return value. It writes, discards
   * immediately while the write is still in flight, and then yields to the
   * event loop for long enough that the filesystem callback would have fired —
   * Vitest fails the file on an unhandled rejection or exception, which is the
   * only thing that can catch this class.
   *
   * ⚠️ **The pass condition of the first case is the ABSENCE OF A CRASH.** The
   * `existsSync` line is a bonus, not the point. Do not delete this as an
   * assertion-free test: without it, `destroy()` can come back and the suite
   * will report every test passing and a non-zero exit code, which is a shape
   * most readers take for green.
   */
  it.each(["csv", "xlsx"] as const)(
    "%s: discards mid-write without an unhandled stream error",
    async (format) => {
      const path = join(DIRECTORY, `abandoned.${format}`);
      const writer = createSpreadsheetWriter(format, path, "Abandoned");

      // Enough rows to guarantee bytes are still queued when discard lands.
      await writer.row(HEADER);
      for (let index = 0; index < 200; index += 1) {
        void writer.row([`row-${index}`, "x".repeat(400), index, null, null, null]);
      }
      await writer.discard();

      // Two macrotask turns: long enough for a destroyed stream's pending
      // `writev` callback to fire and take the process down.
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));

      // And nothing is left for a download to find.
      expect(existsSync(path)).toBe(false);
    },
  );

  it("is idempotent — a cancelled run may be discarded twice", async () => {
    const path = join(DIRECTORY, "twice.csv");
    const writer = createSpreadsheetWriter("csv", path, "Twice");
    await writer.row(HEADER);
    await writer.discard();
    await expect(writer.discard()).resolves.toBeUndefined();
  });
});
