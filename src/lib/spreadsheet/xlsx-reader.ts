import {
  DEFAULT_ZIP_LIMITS,
  ZipReadError,
  readCentralDirectory,
  readNamedEntry,
  type ZipLimits,
} from "./zip-reader.js";

/**
 * Reading SpreadsheetML, without guessing (M42 T42.2a AC3, T42.2f).
 *
 * The mirror of `xlsx-writer.ts`. Its governing rule is the one thing that
 * separates an import that can be trusted from one that cannot:
 *
 * > **When this reader cannot tell what a cell means, it REFUSES. It never
 * > picks the likely answer.**
 *
 * That sounds timid and is the opposite. Excel's helpfulness is the single most
 * common source of silent data corruption in imports: a product reference of
 * `00123` arrives as the number 123, `1-2` arrives as the 2nd of January, and a
 * sixteen-digit identifier arrives rounded. Every one of those is a guess that
 * looked reasonable. A refusal naming the cell costs an operator one minute; a
 * guess costs them a catalogue and they find out weeks later.
 *
 * ## The three refusals this reader is bound to
 *
 * 1. **An unknown number-format code on a cell wanted as a date.** A date in a
 *    spreadsheet is a NUMBER wearing a format; if the format is one we cannot
 *    classify, the number could be anything, and the correct answer is not
 *    "probably a date".
 * 2. **The 1904 date system.** A workbook written by legacy Mac Excel counts
 *    from a different epoch, so every date in it is wrong by 1,462 days —
 *    silently, and in a direction that looks plausible. Refused outright rather
 *    than converted, because a workbook that reaches us with this flag set has
 *    almost certainly been through a conversion we cannot see.
 * 3. **Money read from anything but the raw cell value.** The `<v>` element, not
 *    the formatted display text: the display is what the author's locale chose
 *    to show, and reading it turns `1 234,56 €` into whatever `parseFloat`
 *    makes of it.
 */

/** A cell as it actually arrived, before a column's declared type is applied. */
export type RawCell =
  | { kind: "empty" }
  | { kind: "text"; text: string }
  | {
      kind: "number";
      value: number;
      /** How the file formatted it. */
      format: NumberFormatKind;
      /**
       * The digits exactly as the file spelled them.
       *
       * Kept because `value` has already lost information for anything past 2^53:
       * `9007199254740993` parses to `...992`. A column declared as TEXT — a
       * reference, an external identifier — must recover the original digits, and
       * by the time the number has been through a double it is too late. This is
       * T42.2a AC3's "the original text is preserved where it matters", and this
       * is where it matters.
       */
      raw: string;
    }
  | { kind: "boolean"; value: boolean }
  | { kind: "error"; text: string };

/** What a cell's style says its number IS. `unknown` is a refusal, not a default. */
export type NumberFormatKind = "general" | "numeric" | "date" | "unknown";

/**
 * Per-cell and per-row bounds for a workbook (M42 T42.2f AC3).
 *
 * The ZIP guard bounds what the archive may EXPAND to; these bound what one
 * cell and one sheet may be once expanded. Both are needed and neither implies
 * the other: a 20 MB shared-strings part is a perfectly ordinary ratio for a
 * ZIP and a single 20 MB cell for a reader, and a workbook of a million rows
 * decompresses unremarkably.
 *
 * The numbers match `DEFAULT_CSV_LIMITS` deliberately. An operator who is told
 * their file has too many rows should get the same answer whichever format they
 * saved it as, and two formats with two different ceilings is a support
 * question nobody can answer from the message.
 */
export interface XlsxLimits {
  maxCellBytes: number;
  maxRows: number;
}

export const DEFAULT_XLSX_LIMITS: XlsxLimits = {
  maxCellBytes: 64 * 1024,
  maxRows: 1_000_000,
};

export class XlsxReadError extends Error {
  constructor(
    readonly key: string,
    readonly detail?: string,
  ) {
    super(detail ? `${key}: ${detail}` : key);
    this.name = "XlsxReadError";
  }
}

/** One parsed sheet: a header row and the rows under it, both already decoded. */
export interface SheetData {
  name: string;
  /** Every row, including the header, indexed from the file's own row numbers. */
  rows: { rowNumber: number; cells: RawCell[] }[];
}

// ---------------------------------------------------------------------------
// XML scanning
// ---------------------------------------------------------------------------

/**
 * Decode XML text, including Excel's `_xHHHH_` control-character escape.
 *
 * `_x005F_` is the escape for a literal `_x`, so it has to be handled before
 * the general form or `_x005F_x0041_` decodes to `A` instead of the literal
 * text `_x0041_` — which is the case `xlsx-writer.ts` encodes and this reverses.
 */
function decodeXmlText(raw: string): string {
  const entities = raw.replace(
    /&(?:amp|lt|gt|quot|apos|#(\d+)|#[xX]([0-9a-fA-F]+));/g,
    (match, dec: string | undefined, hex: string | undefined) => {
      if (dec !== undefined) return String.fromCodePoint(Number(dec));
      if (hex !== undefined) return String.fromCodePoint(Number.parseInt(hex, 16));
      return (
        { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'" }[match] ?? match
      );
    },
  );

  // Escaped rather than literal NUL bytes. A raw NUL in a source file makes
  // git, grep and every review tool treat the WHOLE file as binary — the
  // diff reads "Binary files differ" and 375 lines become unreviewable.
  const ESCAPED_UNDERSCORE = "\u0000ESCAPED_UNDERSCORE\u0000";
  return entities
    .replace(/_x005F_/g, ESCAPED_UNDERSCORE)
    .replace(/_x([0-9a-fA-F]{4})_/g, (_m, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .split(ESCAPED_UNDERSCORE)
    .join("_x");
}

/** Read one attribute off an opening tag's attribute text. */
function attr(tag: string, name: string): string | undefined {
  const match = new RegExp(`${name}\\s*=\\s*"([^"]*)"`).exec(tag);
  return match?.[1];
}

/** Every `<name ...>...</name>` block, with its opening tag and inner text. */
function* blocks(xml: string, name: string): Generator<{ open: string; inner: string }> {
  const pattern = new RegExp(`<${name}(\\s[^>]*?)?(/)?>`, "g");
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(xml)) !== null) {
    const open = match[0];
    if (match[2] === "/") {
      yield { open, inner: "" };
      continue;
    }
    const close = xml.indexOf(`</${name}>`, pattern.lastIndex);
    if (close === -1) return;
    yield { open, inner: xml.slice(pattern.lastIndex, close) };
    pattern.lastIndex = close + name.length + 3;
  }
}

// ---------------------------------------------------------------------------
// Number formats
// ---------------------------------------------------------------------------

/**
 * The built-in format ids that mean a date or a time.
 *
 * 14–22 are the date and time formats; 45–47 are the elapsed-time ones. Every
 * other built-in id is a number, a currency or a fraction. The list is fixed by
 * the file format, which is why it can be a literal here rather than a guess.
 */
const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

/** The built-in ids that are definitely NOT dates — numbers, currency, percent. */
const BUILTIN_NUMERIC_FORMATS = new Set([0, 1, 2, 3, 4, 9, 10, 11, 12, 13, 37, 38, 39, 40, 48, 49]);

/**
 * Classify a custom format code by its own tokens.
 *
 * Literal text in a format code lives inside quotes, brackets or after a
 * backslash, and stripping those first is what stops a currency format like
 * `"$"#,##0` from reading as a date because of the `$`... and, more to the
 * point, stops `[$-409]d/m/yyyy` being misread the other way. What remains is
 * the actual pattern.
 */
function classifyFormatCode(code: string): NumberFormatKind {
  const trimmed = code.trim();

  // `General` and `@` as CUSTOM codes, which is not a corner case: LibreOffice
  // writes `<numFmt numFmtId="164" formatCode="General"/>` and points ordinary
  // number cells at it, rather than using built-in id 0. Without this, every
  // plain number in a file Calc saved classifies as `unknown` and a money
  // column is refused — a false refusal on a completely ordinary spreadsheet.
  // The openpyxl fixture does not exercise it; the LibreOffice one found it,
  // which is the argument for binding this reader to files real tools wrote.
  //
  // `@` is the text format. It says how to DISPLAY the cell and nothing about
  // what the number means, so it carries no opinion either — the cell's own
  // `t` attribute is what decides whether the value is text.
  if (/^general$/i.test(trimmed) || trimmed === "@") return "general";

  const bare = trimmed
    .replace(/"[^"]*"/g, "")
    .replace(/\[[^\]]*\]/g, "")
    .replace(/\\./g, "");
  // A date pattern uses y, d, or one of the time units. `m` alone is ambiguous
  // — it is minutes as often as months — so it never decides on its own.
  if (/[yd]/i.test(bare) || /h|s/i.test(bare)) return "date";
  if (/[#0?]/.test(bare)) return "numeric";
  // A format code we cannot place. Not "probably a number".
  return "unknown";
}

/** styles.xml, reduced to what a reader needs: per-style-index format kind. */
function parseStyles(xml: string): NumberFormatKind[] {
  const custom = new Map<number, string>();
  for (const { open } of blocks(xml, "numFmt")) {
    const id = Number(attr(open, "numFmtId"));
    const code = attr(open, "formatCode");
    if (Number.isFinite(id) && code !== undefined) custom.set(id, decodeXmlText(code));
  }

  const kinds: NumberFormatKind[] = [];
  // Only the `cellXfs` block: `cellStyleXfs` earlier in the file has the same
  // shape and is NOT what a cell's `s` attribute indexes into.
  const cellXfs = /<cellXfs[\s>][\s\S]*?<\/cellXfs>/.exec(xml)?.[0] ?? "";
  for (const { open } of blocks(cellXfs, "xf")) {
    const id = Number(attr(open, "numFmtId") ?? "0");
    if (custom.has(id)) {
      kinds.push(classifyFormatCode(custom.get(id)!));
    } else if (BUILTIN_DATE_FORMATS.has(id)) {
      kinds.push("date");
    } else if (BUILTIN_NUMERIC_FORMATS.has(id)) {
      kinds.push(id === 0 ? "general" : "numeric");
    } else {
      // A built-in id outside both lists, or a custom id whose definition the
      // file never supplied. Either way we do not know what it means.
      kinds.push("unknown");
    }
  }
  return kinds;
}

/** sharedStrings.xml → the string table, rich-text runs concatenated. */
function parseSharedStrings(xml: string): string[] {
  const strings: string[] = [];
  for (const { inner } of blocks(xml, "si")) {
    let text = "";
    for (const run of blocks(inner, "t")) text += decodeXmlText(run.inner);
    strings.push(text);
  }
  return strings;
}

/** `"BC7"` → 80. The inverse of the writer's `columnName`. */
export function columnIndex(reference: string): number {
  const letters = /^([A-Z]+)/.exec(reference)?.[1] ?? "";
  let index = 0;
  for (const letter of letters) index = index * 26 + (letter.charCodeAt(0) - 64);
  return index - 1;
}

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

/**
 * An Excel serial number to a real date — refusing the day that never existed.
 *
 * The 1900 system counts 1900 as a leap year because Lotus 1-2-3 did and
 * compatibility outlived the bug. So serial 60 is "1900-02-29", a date that has
 * never existed, and every serial above it is offset by that phantom day.
 *
 * Serials at or below 59 use the honest offset; 61 and above use the one that
 * absorbs the phantom day; **60 itself is refused**, because there is no
 * correct answer and picking either neighbour is exactly the kind of quiet
 * guess this reader exists not to make.
 */
export function serialToDate(serial: number): Date {
  if (serial >= 60 && serial < 61) {
    throw new XlsxReadError("transfer.import.xlsx.phantom_leap_day", String(serial));
  }
  const epochOffset = serial < 60 ? 25568 : 25569;
  return new Date(Math.round((serial - epochOffset) * 86_400_000));
}

// ---------------------------------------------------------------------------
// The reader
// ---------------------------------------------------------------------------

/** Read the first worksheet of an XLSX buffer. */
export async function readXlsx(
  buffer: Buffer,
  limits: ZipLimits = DEFAULT_ZIP_LIMITS,
  cellLimits: XlsxLimits = DEFAULT_XLSX_LIMITS,
): Promise<SheetData> {
  let entries;
  try {
    entries = readCentralDirectory(buffer, limits);
  } catch (error) {
    if (error instanceof ZipReadError) throw new XlsxReadError(error.key, error.detail);
    throw error;
  }

  const read = async (name: string): Promise<string | null> => {
    if (!entries.some((entry) => entry.name === name)) return null;
    try {
      return (await readNamedEntry(buffer, entries, name, limits)).toString("utf8");
    } catch (error) {
      if (error instanceof ZipReadError) throw new XlsxReadError(error.key, error.detail);
      throw error;
    }
  };

  const workbook = await read("xl/workbook.xml");
  if (workbook === null) throw new XlsxReadError("transfer.import.xlsx.not_a_workbook");

  // Refusal 2. `date1904="1"` or `="true"`; the attribute lives on `workbookPr`.
  const workbookPr = /<workbookPr\b[^>]*>/.exec(workbook)?.[0] ?? "";
  const date1904 = attr(workbookPr, "date1904");
  if (date1904 === "1" || date1904 === "true") {
    throw new XlsxReadError("transfer.import.xlsx.date_system_1904");
  }

  const sheetName = decodeXmlText(attr(/<sheet\b[^>]*>/.exec(workbook)?.[0] ?? "", "name") ?? "");

  const styleKinds = parseStyles((await read("xl/styles.xml")) ?? "");
  const shared = parseSharedStrings((await read("xl/sharedStrings.xml")) ?? "");

  // The first sheet by convention, matching what the writer produces. A
  // multi-sheet workbook is not an error; its later sheets are simply not what
  // an import reads, and saying so is the documented rule.
  const sheetXml =
    (await read("xl/worksheets/sheet1.xml")) ??
    (await read(entries.find((e) => e.name.startsWith("xl/worksheets/"))?.name ?? ""));
  if (sheetXml === null) throw new XlsxReadError("transfer.import.xlsx.no_worksheet");

  const rows: SheetData["rows"] = [];
  for (const row of blocks(sheetXml, "row")) {
    const rowNumber = Number(attr(row.open, "r") ?? rows.length + 1);
    const cells: RawCell[] = [];
    for (const cell of blocks(row.inner, "c")) {
      const reference = attr(cell.open, "r");
      // Honour the cell's own column reference: a row that skips empty cells
      // would otherwise shift every value after the gap one column left, which
      // is the classic silent misalignment of a hand-rolled reader.
      const index = reference ? columnIndex(reference) : cells.length;
      while (cells.length < index) cells.push({ kind: "empty" });
      const decoded = decodeCell(cell.open, cell.inner, shared, styleKinds);
      // Measured in BYTES on the decoded text, not in characters on the raw
      // XML: an escaped cell is several times its own length as markup, so a
      // limit applied to the source would refuse ordinary Persian text while
      // letting a large ASCII cell through.
      const size = Buffer.byteLength(cellSizeText(decoded), "utf8");
      if (size > cellLimits.maxCellBytes) {
        throw new XlsxReadError("transfer.import.xlsx.cell_too_large", String(rowNumber));
      }
      cells[index] = decoded;
    }
    rows.push({ rowNumber, cells });
    if (rows.length > cellLimits.maxRows) {
      throw new XlsxReadError("transfer.import.xlsx.too_many_rows", String(cellLimits.maxRows));
    }
  }

  return { name: sheetName, rows };
}

/** The text a cell's size is measured against — its value, however it is held. */
function cellSizeText(cell: RawCell): string {
  switch (cell.kind) {
    case "text":
      return cell.text;
    case "number":
      return cell.raw;
    case "error":
      return cell.text;
    default:
      return "";
  }
}

/** One `<c>` element to a raw cell. */
function decodeCell(
  open: string,
  inner: string,
  shared: readonly string[],
  styleKinds: readonly NumberFormatKind[],
): RawCell {
  const type = attr(open, "t") ?? "n";
  const styleIndex = Number(attr(open, "s") ?? "0");

  if (type === "inlineStr") {
    let text = "";
    for (const run of blocks(inner, "t")) text += decodeXmlText(run.inner);
    return { kind: "text", text };
  }

  // Refusal 3 lives here: the value is read from `<v>`, never from any cached
  // display text the file may also carry.
  const rawValue = [...blocks(inner, "v")][0]?.inner;
  if (rawValue === undefined || rawValue === "") return { kind: "empty" };
  const value = decodeXmlText(rawValue);

  if (type === "s") {
    const text = shared[Number(value)];
    return text === undefined ? { kind: "empty" } : { kind: "text", text };
  }
  if (type === "str") return { kind: "text", text: value };
  if (type === "b") return { kind: "boolean", value: value === "1" };
  if (type === "e") return { kind: "error", text: value };

  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return { kind: "text", text: value };
  return {
    kind: "number",
    value: numeric,
    format: styleKinds[styleIndex] ?? "general",
    raw: value,
  };
}
