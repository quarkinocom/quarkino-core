import { readFile } from "node:fs/promises";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSpreadsheetWriter, SPREADSHEET_ENCODINGS } from "../../lib/spreadsheet/index.js";
import type { SpreadsheetCell } from "../../lib/spreadsheet/index.js";
import type { ExportFormat } from "../export/types.js";
import type { ResolvedImporter } from "./define.js";
import type { ImportColumn } from "./types.js";

/**
 * A blank file with the right columns and one example row (M57 T57.2, #373).
 *
 * The cheapest multiplier in the milestone, and the reason is that nothing here
 * knows about any particular importer. The header is
 * `definition.columns.map(c => c.label)` and the example row is one cell per
 * DECLARED TYPE, so a new importer gets a correct template on the day it is
 * registered, with no file to write and nothing to keep in step.
 *
 * ## It is written by the export writer, not by a second one
 *
 * `createSpreadsheetWriter` is what produces every export in this system, and
 * it is what produces this. A template assembled by string concatenation would
 * be a second opinion about quoting, encoding and the BOM — and the one file an
 * operator is guaranteed to open in a spreadsheet is the worst place to hold a
 * second opinion. Two rows through the real writer costs nothing and cannot
 * disagree with the file the export produces.
 *
 * ## What the example row is for, and what it is NOT
 *
 * It shows the SHAPE a cell must take: minor units rather than a formatted
 * decimal, an ISO date rather than whatever the operator's locale writes,
 * `TRUE` rather than a tick. That is the whole of it. The values are not
 * expected to pass a definition's `validateRow` — an example currency code that
 * the instance happens to have would be a coincidence, and inventing one would
 * mean this file reading the database. So the template PARSES cleanly and its
 * example row is meant to be replaced, which is what a template is.
 *
 * ## Read-only columns are present, deliberately
 *
 * The file an operator corrects is the one an export produced, and an export
 * carries every column. Omitting the read-only ones here would produce a
 * template that does not look like the file they will actually be working
 * with — and the match columns are read-only, so a template without them is one
 * where every row creates a duplicate. `parse-file.ts` refuses such a file, and
 * a template should not be the thing that trips it.
 */

/** How many rows a template holds, header included. Named so a test can say why. */
export const TEMPLATE_ROW_COUNT = 2;

/**
 * One example cell for a column, decided by its declared type alone.
 *
 * Type and nothing else: a per-key table would be a list to keep in step with
 * every definition, which is the thing this file exists not to have.
 */
export function exampleCell(column: ImportColumn): SpreadsheetCell {
  switch (column.type) {
    case "money":
      // Minor units, and a value whose decimal reading would be obviously
      // wrong: 1250 is 12.50 in a two-decimal currency and 1250 in one with
      // none. An example of `12.50` here would teach exactly the mistake
      // T42.3c's round-trip contract exists to prevent.
      return 1250;
    case "integer":
      return 1;
    case "number":
      return 1.5;
    case "boolean":
      return false;
    case "date":
      // The form `coerce.ts` accepts without guessing, spelled the way the
      // export writes it.
      return "2026-01-01";
    case "text":
    default:
      return "example";
  }
}

/** The header row: the labels, in the importer's own column order. */
export function templateHeader(importer: ResolvedImporter): SpreadsheetCell[] {
  return importer.columns.map((column) => column.label);
}

/** The example row, aligned to the header. */
export function templateExampleRow(importer: ResolvedImporter): SpreadsheetCell[] {
  return importer.columns.map((column) => exampleCell(column));
}

/** What the download is called and what it is served as. */
export function templateFileName(importer: ResolvedImporter, format: ExportFormat): string {
  return `${importer.exporterKey.split(".").pop() ?? importer.key}-template.${
    SPREADSHEET_ENCODINGS[format].extension
  }`;
}

/**
 * Build the template and hand back its bytes.
 *
 * A scratch file rather than an in-memory writer, because the writers write to
 * a path — the same shape `run-file.ts` uses, minus the object store, and with
 * the same `finally` so a failure does not leave a directory behind. The file
 * is two rows, so holding it whole is not the thing `build-file.ts` warns
 * about.
 */
export async function buildImportTemplate(
  importer: ResolvedImporter,
  format: ExportFormat,
): Promise<Buffer> {
  const scratch = await mkdtemp(join(tmpdir(), "qc-template-"));
  const path = join(scratch, templateFileName(importer, format));
  try {
    // The columns, because a JSONL template is an OBJECT and an object needs
    // its keys (T57.6). Without them the file would be a single `{}` — a
    // template that parses, downloads and teaches nothing, which is the shape
    // of bug this endpoint is least likely to have reported against it.
    const writer = createSpreadsheetWriter(format, path, importer.label, importer.columns);
    await writer.row(templateHeader(importer));
    await writer.row(templateExampleRow(importer));
    await writer.finish();
    return await readFile(path);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
