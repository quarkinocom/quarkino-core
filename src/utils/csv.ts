/**
 * The RFC-4180 cell rule, and nothing else.
 *
 * 🔴 This file used to export `toCsv`, a whole-document builder that quoted
 * separators and left formula leaders alone — so two admin exports handed
 * `=cmd|'/c calc'!A0` to whoever opened the file (#955). The guard existed, in
 * `src/lib/spreadsheet/formula-guard.ts`, and the second writer never called
 * it.
 *
 * The repair is not a third writer: the document builders BOTH live in
 * `lib/spreadsheet` now — `CsvWriter` for a stream, `toCsvDocument` for a
 * string — and both render a cell through `neutralise` before this function
 * quotes it. What is left here is the quoting rule alone, which has no opinion
 * about formulas and should not have one.
 */

/** Escapes a single cell: wrap in quotes and double internal quotes when needed. */
export function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}
