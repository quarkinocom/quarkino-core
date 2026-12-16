import { createReadStream, createWriteStream, type WriteStream } from "node:fs";
import { unlink } from "node:fs/promises";
import { once } from "node:events";
import { deflateToFile, ZipWriter } from "./zip-writer.js";
import { neutralise } from "./formula-guard.js";

/**
 * A forward-only XLSX writer (M42 T42.1b).
 *
 * ## Inline strings, and why that is the design rather than a shortcut
 *
 * A normal XLSX puts every distinct string in a shared-strings table and the
 * sheet refers to it by index — smaller files, and impossible to stream: the
 * table is not complete until the last row has been read, so the whole sheet
 * has to be held or walked twice. `t="inlineStr"` puts the text in the cell.
 * The file is larger and the writer never looks back, which is the trade
 * T42.1b AC1 is asking for.
 *
 * ## Dates are ISO-8601 TEXT, not serial numbers
 *
 * The native representation is a number counted from an epoch that is either
 * 1900 or 1904 depending on a workbook flag, rendered through a number-format
 * code. Two things follow. AC2 requires the CSV and the XLSX of one export to
 * carry IDENTICAL values, and a serial number is not what the CSV says. And
 * the 1900/1904 ambiguity is a four-year silent shift — the exact class of
 * error this milestone exists to refuse. An ISO-8601 string is unambiguous,
 * sorts correctly as text, and is what our own import reads back.
 *
 * The cost is that Excel shows a date as text rather than as a formatted date.
 * That is the right cost: an export is an interchange file, and a value that
 * survives is worth more than one that renders prettily.
 */

/** What a cell can hold. `null` is an empty cell, never the string "null". */
export type SpreadsheetCell = string | number | boolean | Date | null;

const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const SHEET_NAMESPACE = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const RELATIONSHIP_NAMESPACE = "http://schemas.openxmlformats.org/package/2006/relationships";
const DOCUMENT_RELATIONSHIPS =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/**
 * Characters XML 1.0 cannot represent at all, escaped the way Excel does.
 *
 * A NUL or a form feed in a database column is rare and real, and a document
 * containing one raw is not well-formed — a reader rejects the whole FILE
 * rather than the cell. Excel's own answer is `_xHHHH_`, so that is what this
 * writes; a literal `_xHHHH_` in the source data is escaped first, otherwise
 * the two would be indistinguishable on the way back.
 *
 * Tab, newline and carriage return are legal in XML and are left alone.
 */
function escapeControlCharacters(value: string): string {
  // eslint-disable-next-line no-control-regex -- the point of the function is the control range
  const forbidden = /[\x00-\x08\x0B\x0C\x0E-\x1F]/g;
  return value.replace(/_(x[0-9A-Fa-f]{4})_/g, "_x005F_$1_").replace(forbidden, (character) => {
    const code = character.codePointAt(0) ?? 0;
    return `_x${code.toString(16).toUpperCase().padStart(4, "0")}_`;
  });
}

function escapeXml(value: string): string {
  return escapeControlCharacters(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/** `0 -> A`, `25 -> Z`, `26 -> AA` — the spreadsheet column name for an index. */
export function columnName(index: number): string {
  let name = "";
  let remaining = index;
  while (remaining >= 0) {
    name = String.fromCharCode(65 + (remaining % 26)) + name;
    remaining = Math.floor(remaining / 26) - 1;
  }
  return name;
}

/**
 * The text a cell carries, and whether it is a number.
 *
 * A number stays a number so a money column sums; everything else becomes a
 * string and is guarded. That split is also why {@link neutralise} is applied
 * here rather than further up: a guarded numeric cell would be a label, and a
 * label does not add up.
 */
function renderCell(value: SpreadsheetCell): { numeric: boolean; text: string } {
  if (value === null) return { numeric: false, text: "" };
  if (typeof value === "number") {
    // A non-finite number has no XLSX representation, and an empty cell is the
    // honest one — writing "Infinity" would produce text that looks like a
    // figure and sums to nothing.
    return Number.isFinite(value)
      ? { numeric: true, text: String(value) }
      : { numeric: false, text: "" };
  }
  if (typeof value === "boolean") return { numeric: false, text: value ? "true" : "false" };
  if (value instanceof Date) return { numeric: false, text: value.toISOString() };
  return { numeric: false, text: neutralise(value) };
}

function cellXml(reference: string, value: SpreadsheetCell): string {
  const { numeric, text } = renderCell(value);
  if (text === "") return "";
  if (numeric) return `<c r="${reference}"><v>${text}</v></c>`;
  return `<c r="${reference}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(text)}</t></is></c>`;
}

/** One `<row>`, ready to be appended to the sheet. */
export function rowXml(cells: readonly SpreadsheetCell[], rowNumber: number): string {
  const parts = cells.map((cell, index) => cellXml(`${columnName(index)}${rowNumber}`, cell));
  return `<row r="${rowNumber}">${parts.join("")}</row>`;
}

const CONTENT_TYPES = `${XML_DECLARATION}
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;

const ROOT_RELATIONSHIPS = `${XML_DECLARATION}
<Relationships xmlns="${RELATIONSHIP_NAMESPACE}">
<Relationship Id="rId1" Type="${DOCUMENT_RELATIONSHIPS}/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

const WORKBOOK_RELATIONSHIPS = `${XML_DECLARATION}
<Relationships xmlns="${RELATIONSHIP_NAMESPACE}">
<Relationship Id="rId1" Type="${DOCUMENT_RELATIONSHIPS}/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="${DOCUMENT_RELATIONSHIPS}/styles" Target="styles.xml"/>
</Relationships>`;

/**
 * The minimum stylesheet a reader will accept.
 *
 * Nothing here formats anything — every value is text or a plain number by
 * design. It exists because some readers refuse a workbook whose relationships
 * promise a stylesheet that is absent, and promising none at all is the less
 * well-trodden path through other people's parsers.
 */
const STYLES = `${XML_DECLARATION}
<styleSheet xmlns="${SHEET_NAMESPACE}">
<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="1"><fill><patternFill patternType="none"/></fill></fills>
<borders count="1"><border/></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>
</styleSheet>`;

function workbookXml(sheetName: string): string {
  return `${XML_DECLARATION}
<workbook xmlns="${SHEET_NAMESPACE}" xmlns:r="${DOCUMENT_RELATIONSHIPS}">
<sheets><sheet name="${escapeXml(sheetName)}" sheetId="1" r:id="rId1"/></sheets>
</workbook>`;
}

/**
 * The sheet name a workbook will accept.
 *
 * Excel refuses `: \ / ? * [ ]` and anything over 31 characters, and refuses
 * the whole FILE rather than the name — so a form titled "Q1: leads" would
 * otherwise produce an export nobody can open. Sanitised rather than rejected:
 * the sheet name is a label, and the export is the point.
 */
export function safeSheetName(name: string): string {
  const cleaned = name.replace(/[:\\/?*[\]]/g, " ").trim();
  return cleaned === "" ? "Sheet1" : cleaned.slice(0, 31);
}

/**
 * Build one `.xlsx` at `path`, one row at a time.
 *
 * The sheet XML is streamed to scratch disk and compressed from there, so a
 * ten-million-row export costs the same memory as a ten-row one. Nothing is
 * retained between {@link row} calls but the row counter.
 */
export class XlsxWriter {
  readonly #path: string;
  readonly #sheetName: string;
  readonly #sheetXmlPath: string;
  readonly #sheetDeflatePath: string;
  readonly #sheetStream: WriteStream;
  #rowNumber = 0;
  #needsDrain = false;
  #finished = false;

  constructor(path: string, sheetName = "Sheet1") {
    this.#path = path;
    this.#sheetName = safeSheetName(sheetName);
    this.#sheetXmlPath = `${path}.sheet.xml`;
    this.#sheetDeflatePath = `${path}.sheet.deflate`;
    this.#sheetStream = createWriteStream(this.#sheetXmlPath);
    this.#append(`${XML_DECLARATION}<worksheet xmlns="${SHEET_NAMESPACE}"><sheetData>`);
  }

  #append(chunk: string): void {
    if (!this.#sheetStream.write(chunk)) this.#needsDrain = true;
  }

  /**
   * Append one row.
   *
   * Awaiting the returned promise is what keeps a fast producer from queueing
   * rows in memory: when the stream reports backpressure this does not resolve
   * until it drains, so the read side of the export slows to the write side's
   * pace instead of buffering the difference.
   */
  async row(cells: readonly SpreadsheetCell[]): Promise<void> {
    this.#rowNumber += 1;
    this.#append(rowXml(cells, this.#rowNumber));
    if (this.#needsDrain) {
      this.#needsDrain = false;
      await once(this.#sheetStream, "drain");
    }
  }

  /** How many rows have been written, the header included. */
  get rowCount(): number {
    return this.#rowNumber;
  }

  /** Close the sheet, assemble the archive, and return its byte length. */
  async finish(): Promise<number> {
    if (this.#finished) throw new Error("XlsxWriter.finish() called twice");
    this.#finished = true;
    this.#append("</sheetData></worksheet>");
    this.#sheetStream.end();
    await once(this.#sheetStream, "finish");

    const zip = new ZipWriter(this.#path);
    try {
      const deflated = await deflateToFile(
        createReadStream(this.#sheetXmlPath),
        this.#sheetDeflatePath,
      );
      await zip.addBuffer("[Content_Types].xml", Buffer.from(CONTENT_TYPES, "utf8"));
      await zip.addBuffer("_rels/.rels", Buffer.from(ROOT_RELATIONSHIPS, "utf8"));
      await zip.addBuffer("xl/workbook.xml", Buffer.from(workbookXml(this.#sheetName), "utf8"));
      await zip.addBuffer(
        "xl/_rels/workbook.xml.rels",
        Buffer.from(WORKBOOK_RELATIONSHIPS, "utf8"),
      );
      await zip.addBuffer("xl/styles.xml", Buffer.from(STYLES, "utf8"));
      await zip.addDeflatedFile("xl/worksheets/sheet1.xml", deflated);
      return await zip.finish();
    } catch (error) {
      await zip.discard();
      throw error;
    } finally {
      // The scratch sheet holds the same rows as the export, so leaving it
      // behind would be a second unmanaged copy of whatever was exported —
      // which for a customer export is precisely what D42.3 is about.
      await unlink(this.#sheetXmlPath).catch(() => {});
      await unlink(this.#sheetDeflatePath).catch(() => {});
    }
  }

  /**
   * Abandon the file, leaving nothing a download could find.
   *
   * `end()` and WAIT, never `destroy()` — see `CsvWriter.discard` for what
   * destroying a stream with writes in flight does, and why it was invisible
   * until a whole-suite run reported every test passing and exit code 1.
   */
  async discard(): Promise<void> {
    if (this.#finished) return;
    this.#finished = true;
    this.#sheetStream.end();
    await once(this.#sheetStream, "close").catch(() => {});
    await unlink(this.#sheetXmlPath).catch(() => {});
    await unlink(this.#sheetDeflatePath).catch(() => {});
    await unlink(this.#path).catch(() => {});
  }
}
