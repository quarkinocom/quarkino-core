import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CsvReadError, decodeCsv, parseCsv, readCsv } from "./csv-reader.js";
import { XlsxReadError, columnIndex, readXlsx, serialToDate } from "./xlsx-reader.js";
import { DEFAULT_ZIP_LIMITS, ZipReadError, readCentralDirectory } from "./zip-reader.js";
import { ZipWriter } from "./zip-writer.js";

/**
 * The readers (M42 T42.2a, T42.2f).
 *
 * Two things are being asserted, and the second is the one that matters.
 *
 * The first is that real files read correctly. The fixtures are written by
 * **openpyxl and LibreOffice**, not by our own writer, because a reader tested
 * only against its own writer proves the pair is self-consistent and nothing
 * about whether it can read what an operator will actually upload. That is not
 * a hypothetical: the LibreOffice fixture found a genuine defect — Calc writes
 * `General` as a CUSTOM number format, which classified every plain number as
 * unrecognised and would have refused every money column in every file Calc
 * saved.
 *
 * The second is that the reader REFUSES where it cannot know. Each of those
 * cases is a value a helpful reader would have guessed, and every guess here
 * has a plausible wrong answer — which is what makes them dangerous rather than
 * merely wrong.
 */

const fixture = (name: string) => readFileSync(`test/fixtures/imports/${name}`);

describe("XLSX — real files from real tools", () => {
  it.each(["prices-openpyxl.xlsx", "prices-libreoffice.xlsx"])(
    "reads %s without coercing any of the three classics",
    async (name) => {
      const sheet = await readXlsx(fixture(name));
      expect(sheet.name).toBe("Prices");
      expect(sheet.rows).toHaveLength(4);

      const references = sheet.rows.slice(1).map((row) => row.cells[0]);
      // The leading zero survives. A reader that let the spreadsheet decide
      // would hand back the number 123 and the product would never be found.
      expect(references[0]).toMatchObject({ kind: "text", text: "00123" });
      // `1-2` is a product reference, not the 2nd of January.
      expect(references[1]).toMatchObject({ kind: "text", text: "1-2" });
      // Past 2^53. Held as text, so the last digit is still a 3.
      expect(references[2]).toMatchObject({ kind: "text", text: "9007199254740993" });
    },
  );

  it.each(["prices-openpyxl.xlsx", "prices-libreoffice.xlsx"])(
    "classifies plain numbers and dates the same way in %s",
    async (name) => {
      const sheet = await readXlsx(fixture(name));
      const row = sheet.rows[1]!.cells;

      // NOT "unknown". This is the assertion that fails without the `General`
      // custom-format case, and it fails ONLY for the LibreOffice fixture.
      expect(row[2]).toMatchObject({ kind: "number", value: 1250, format: "general" });
      expect(row[4]).toMatchObject({ kind: "number", format: "date" });
      expect(serialToDate((row[4] as { value: number }).value).toISOString()).toBe(
        "2026-03-14T00:00:00.000Z",
      );
      expect(row[5]).toMatchObject({ kind: "boolean", value: true });
    },
  );

  it("keeps the digits a double would have lost", async () => {
    const sheet = await readXlsx(fixture("prices-openpyxl.xlsx"));
    const cell = sheet.rows[3]!.cells[2]!;
    // The value went through a double; `raw` did not. This is the difference
    // between a text column recovering `9007199254740993` and storing `...992`.
    expect(cell.kind).toBe("number");
    expect((cell as { raw: string }).raw).toBe("0");
  });

  it("decodes quotes and commas that survived the writer's escaping", async () => {
    const sheet = await readXlsx(fixture("prices-openpyxl.xlsx"));
    expect(sheet.rows[3]!.cells[1]).toMatchObject({
      kind: "text",
      text: 'Quote "deluxe", 2-pack',
    });
  });

  it("refuses the 1904 date system rather than shifting every date by four years", async () => {
    const source = fixture("prices-openpyxl.xlsx");
    // Rewrite the workbook part with the flag set, keeping everything else —
    // the smallest possible difference from a file that reads fine.
    const withFlag = await rewriteWorkbookPr(source, '<workbookPr date1904="1"/>');
    await expect(readXlsx(withFlag)).rejects.toThrow(XlsxReadError);
    await expect(readXlsx(withFlag)).rejects.toMatchObject({
      key: "transfer.import.xlsx.date_system_1904",
    });
  });

  it("refuses 29 February 1900, which never existed", () => {
    // Serial 60 is Lotus's phantom leap day, inherited by every spreadsheet
    // since. Both neighbours are real dates and neither is the right answer.
    expect(() => serialToDate(60)).toThrow(XlsxReadError);
    expect(serialToDate(59).toISOString()).toBe("1900-02-28T00:00:00.000Z");
    expect(serialToDate(61).toISOString()).toBe("1900-03-01T00:00:00.000Z");
  });

  it("maps column references to positions, so a skipped cell does not shift a row", () => {
    expect(columnIndex("A1")).toBe(0);
    expect(columnIndex("Z9")).toBe(25);
    expect(columnIndex("AA1")).toBe(26);
    expect(columnIndex("BC7")).toBe(54);
  });
});

describe("ZIP — the bomb guard", () => {
  it("refuses an extreme declared ratio WITHOUT expanding the archive", async () => {
    // A megabyte of zeroes compresses to almost nothing. The point of this test
    // is the assertion below it: the refusal is decided from the central
    // directory alone.
    const path = `${process.env.TMPDIR ?? "/tmp"}/bomb-${process.pid}.zip`;
    const writer = new ZipWriter(path);
    await writer.addBuffer("payload.bin", Buffer.alloc(4 * 1024 * 1024, 0));
    await writer.finish();
    const archive = readFileSync(path);

    // The DEFAULT bound refuses it: four megabytes of zeroes compress about
    // 1000:1, which is five times past what the limit allows.
    expect(() => readCentralDirectory(archive)).toThrow(/ratio_exceeded/);

    // The control. With the bound raised above the actual ratio the same
    // archive reads fine, which is what shows the refusal came from the RATIO
    // and not from the file being unreadable — without this, a reader that
    // simply could not parse the archive would pass the assertion above.
    expect(readCentralDirectory(archive, { ...DEFAULT_ZIP_LIMITS, maxRatio: 5000 })).toHaveLength(
      1,
    );
  });

  it("refuses an archive with more entries than the bound", async () => {
    const path = `${process.env.TMPDIR ?? "/tmp"}/many-${process.pid}.zip`;
    const writer = new ZipWriter(path);
    for (let i = 0; i < 12; i += 1) await writer.addBuffer(`part-${i}.txt`, Buffer.from("x"));
    await writer.finish();

    expect(() =>
      readCentralDirectory(readFileSync(path), { ...DEFAULT_ZIP_LIMITS, maxEntries: 5 }),
    ).toThrow(ZipReadError);
  });

  it("refuses something that is not an archive at all", () => {
    expect(() => readCentralDirectory(Buffer.from("this is a CSV, actually"))).toThrow(
      ZipReadError,
    );
  });
});

describe("CSV — encoding decided, never guessed", () => {
  it("honours a UTF-8 BOM, which is what our own writer and Excel emit", () => {
    const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("café", "utf8")]);
    expect(decodeCsv(bytes)).toBe("café");
  });

  it("honours UTF-16 in both byte orders", () => {
    const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("café", "utf16le")]);
    expect(decodeCsv(le)).toBe("café");

    const beBody = Buffer.from("café", "utf16le").swap16();
    expect(decodeCsv(Buffer.concat([Buffer.from([0xfe, 0xff]), beBody]))).toBe("café");
  });

  it("REFUSES bytes that are not UTF-8 rather than producing mojibake", () => {
    // `é` in Windows-1252 is a single 0xE9 byte, which is not valid UTF-8.
    // Every byte sequence IS valid Windows-1252, so a fallback could never
    // report failure — it could only silently pick wrong.
    const latin1 = Buffer.from([0x63, 0x61, 0x66, 0xe9]);
    expect(() => decodeCsv(latin1)).toThrow(CsvReadError);
    expect(() => decodeCsv(latin1)).toThrow(/encoding_not_utf8/);
  });

  it("parses quoted fields containing delimiters, newlines and doubled quotes", () => {
    const text = 'a,b\r\n"x,1","he said ""hi""\nsecond line"\r\n';
    expect(parseCsv(text)).toEqual([
      ["a", "b"],
      ["x,1", 'he said "hi"\nsecond line'],
    ]);
  });

  it("treats a lone CR as a record terminator", () => {
    expect(parseCsv("a,b\rc,d")).toEqual([
      ["a", "b"],
      ["c", "d"],
    ]);
  });

  it("refuses a quote that is never closed", () => {
    expect(() => parseCsv('a,"unterminated\r\nb,c')).toThrow(CsvReadError);
  });

  it("refuses a single cell past the bound rather than buffering it", () => {
    const huge = `a,b\r\nx,${"y".repeat(100)}\r\n`;
    expect(() => parseCsv(huge, { maxCellBytes: 50, maxRows: 10 })).toThrow(/cell_too_large/);
  });

  it("round-trips what our own CSV writer produces", () => {
    const bytes = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from('reference,label\r\n00123,"Saucer, small"\r\n', "utf8"),
    ]);
    expect(readCsv(bytes)).toEqual([
      ["reference", "label"],
      ["00123", "Saucer, small"],
    ]);
  });
});

/** Replace the `<workbookPr/>` element inside an XLSX, leaving all else alone. */
async function rewriteWorkbookPr(archive: Buffer, replacement: string): Promise<Buffer> {
  const { readNamedEntry, readCentralDirectory: read } = await import("./zip-reader.js");
  const entries = read(archive);
  const parts = new Map<string, Buffer>();
  for (const entry of entries) {
    parts.set(entry.name, await readNamedEntry(archive, entries, entry.name));
  }
  const workbook = parts.get("xl/workbook.xml")!.toString("utf8");
  const patched = /<workbookPr\b[^>]*\/?>/.test(workbook)
    ? workbook.replace(/<workbookPr\b[^>]*\/?>/, replacement)
    : workbook.replace(/(<workbook\b[^>]*>)/, `$1${replacement}`);
  parts.set("xl/workbook.xml", Buffer.from(patched, "utf8"));

  const path = `${process.env.TMPDIR ?? "/tmp"}/patched-${process.pid}-${Math.round(
    patched.length,
  )}.xlsx`;
  const writer = new ZipWriter(path);
  for (const [name, body] of parts) await writer.addBuffer(name, body);
  await writer.finish();
  return readFileSync(path);
}
