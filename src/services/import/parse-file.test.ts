import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defineImporter, type ResolvedImporter } from "./define.js";
import { ImportFileError, parseImportFile } from "./parse-file.js";
import { defineExporter } from "../export/define.js";
import { addTestExporters, removeTestExporters } from "../export/registry.js";

/**
 * Header mapping and the file-level refusals (M42 T42.2a AC2, AC3, AC4).
 *
 * AC4's rule, asserted rather than only documented:
 *
 * | In the file                | What happens                          |
 * | -------------------------- | ------------------------------------- |
 * | a missing WRITABLE column  | the whole file is refused, before row 1 |
 * | a missing MATCH column     | refused — every row would create a duplicate |
 * | a missing read-only column | fine                                  |
 * | an extra column            | ignored, and NAMED in the result      |
 * | a duplicate header         | refused — picking one is a guess      |
 *
 * The extra-column case is the one worth arguing about, and it is a deliberate
 * asymmetry: refusing would break T42.2d's correct-and-re-upload cycle over a
 * column nobody reads, while ignoring it silently is indistinguishable from a
 * misspelled header. So it is ignored AND reported.
 */

const KEY = "test_parse.things";

const exporter = defineExporter({
  key: KEY,
  label: "Things",
  permission: "content_types.export",
  fileStem: "things",
  scope: {
    model: "ContentType",
    listPermission: "content_types.list",
    ownerNote: "A content type has no operator-owner column.",
  },
  filterSchema: { type: "object", properties: {}, additionalProperties: false },
  columns: [
    {
      key: "reference",
      label: "Reference",
      type: "text",
      source: { model: "ContentType", column: "key" },
    },
    { key: "label", label: "Name", type: "text", source: { model: "ContentType", column: "name" } },
    {
      key: "amount_minor",
      label: "Amount",
      type: "money",
      currencyKey: "currency",
      source: { model: "ContentType", column: "name" },
    },
    {
      key: "currency",
      label: "Currency",
      type: "text",
      source: { model: "ContentType", column: "name" },
    },
  ],
  cursorField: "id",
  page: async () => ({ rows: [], nextCursor: null }),
  count: async () => 0,
});

let importer: ResolvedImporter;

beforeEach(() => {
  addTestExporters([exporter]);
  importer = defineImporter(
    {
      key: KEY,
      label: "Things",
      exporterKey: KEY,
      permission: "content_types.edit",
      readOnly: ["reference"],
      match: { columns: ["reference"], find: async () => ({ kind: "none" as const }) },
      apply: async () => ({ action: "create" as const, recordId: "x", model: "ContentType" }),
      model: "ContentType",
    },
    exporter,
  );
});

afterEach(() => removeTestExporters([KEY]));

/** A UTF-8 CSV with a BOM, exactly as `csv-writer.ts` produces one. */
const csv = (text: string) =>
  Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, "utf8")]);

describe("header mapping (AC4)", () => {
  it("matches on column KEYS", async () => {
    const parsed = await parseImportFile(
      csv("reference,label,amount_minor,currency\r\n00123,Cup,1250,EUR\r\n"),
      "csv",
      importer,
    );
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0]!.outcome).toEqual({
      ok: true,
      values: { reference: "00123", label: "Cup", amount_minor: 1250, currency: "EUR" },
    });
  });

  it("matches on the LABELS an exported file actually carries", async () => {
    // This is the case that matters most: the file an operator corrects is the
    // one an export produced, and that file has headers a human can read.
    const parsed = await parseImportFile(
      csv("Reference,Name,Amount,Currency\r\n00123,Cup,1250,EUR\r\n"),
      "csv",
      importer,
    );
    expect(parsed.rows[0]!.outcome).toMatchObject({ ok: true });
    expect(parsed.header).toEqual(["reference", "label", "amount_minor", "currency"]);
  });

  it("is insensitive to case and surrounding whitespace", async () => {
    const parsed = await parseImportFile(
      csv(" REFERENCE , name ,Amount,currency\r\n00123,Cup,1250,EUR\r\n"),
      "csv",
      importer,
    );
    expect(parsed.header).toEqual(["reference", "label", "amount_minor", "currency"]);
  });

  it("REFUSES a missing writable column before reading a single row", async () => {
    await expect(
      parseImportFile(csv("reference,label,currency\r\n00123,Cup,EUR\r\n"), "csv", importer),
    ).rejects.toMatchObject({ key: "transfer.import.file.missing_columns" });
  });

  it("REFUSES a missing match column, because every row would create a duplicate", async () => {
    await expect(
      parseImportFile(csv("label,amount_minor,currency\r\nCup,1250,EUR\r\n"), "csv", importer),
    ).rejects.toMatchObject({ key: "transfer.import.file.missing_match_columns" });
  });

  it("IGNORES an extra column but names it, so a typo is visible", async () => {
    const parsed = await parseImportFile(
      csv("reference,label,amount_minor,currency,my notes\r\n00123,Cup,1250,EUR,check this\r\n"),
      "csv",
      importer,
    );
    expect(parsed.extraColumns).toEqual(["my notes"]);
    // Ignored means IGNORED — it is not in the row's values under any name.
    expect(parsed.rows[0]!.outcome).toEqual({
      ok: true,
      values: { reference: "00123", label: "Cup", amount_minor: 1250, currency: "EUR" },
    });
  });

  it("refuses two headers claiming the same column", async () => {
    // `reference` and `Reference` are the same column twice; there is no
    // correct choice between them.
    await expect(
      parseImportFile(
        csv("reference,Reference,label,amount_minor,currency\r\na,b,Cup,1250,EUR\r\n"),
        "csv",
        importer,
      ),
    ).rejects.toMatchObject({ key: "transfer.import.file.duplicate_column" });
  });

  it("refuses an empty file", async () => {
    await expect(parseImportFile(csv(""), "csv", importer)).rejects.toBeInstanceOf(ImportFileError);
  });
});

describe("rows", () => {
  it("reports EVERY bad cell in a row, not just the first", async () => {
    // An operator fixing a row wants all of its problems at once. A report
    // that reveals them one upload at a time is the ergonomics T42.2d exists
    // to fix.
    const parsed = await parseImportFile(
      csv("reference,label,amount_minor,currency\r\n00123,Cup,12.50,EUR\r\nx,Y,nope,GBP\r\n"),
      "csv",
      importer,
    );
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0]!.outcome).toMatchObject({
      ok: false,
      errors: [
        { column: "amount_minor", key: "transfer.import.cell.not_an_integer", value: "12.50" },
      ],
    });
  });

  it("numbers rows the way the FILE does, so an error can be found by a human", async () => {
    const parsed = await parseImportFile(
      csv("reference,label,amount_minor,currency\r\na,A,1,EUR\r\nb,B,bad,EUR\r\n"),
      "csv",
      importer,
    );
    // Row 3 of the file: the header is row 1.
    expect(parsed.rows[1]!.rowNumber).toBe(3);
  });

  it("skips a wholly blank row rather than reporting four failures for it", async () => {
    const parsed = await parseImportFile(
      csv("reference,label,amount_minor,currency\r\na,A,1,EUR\r\n,,,\r\n"),
      "csv",
      importer,
    );
    expect(parsed.rows).toHaveLength(1);
  });

  it("refuses a file whose bytes are not UTF-8 (AC2)", async () => {
    const latin1 = Buffer.from([0x72, 0x65, 0x66, 0xe9]);
    await expect(parseImportFile(latin1, "csv", importer)).rejects.toMatchObject({
      key: "transfer.import.csv.encoding_not_utf8",
    });
  });
});

describe("XLSX, through the same contract", () => {
  it("reads a real openpyxl file and coerces by declared type", async () => {
    const prices = defineImporter(
      {
        key: "test_parse.prices",
        label: "Prices",
        exporterKey: KEY,
        permission: "content_types.edit",
        readOnly: ["reference"],
        match: { columns: ["reference"], find: async () => ({ kind: "none" as const }) },
        apply: async () => ({ action: "create" as const, recordId: "x", model: "ContentType" }),
        model: "ContentType",
      },
      exporter,
    );

    // A file openpyxl wrote, read through the same contract a CSV goes
    // through. Nothing in `parse-file.ts` branches on format past the reader.
    const buffer = readFileSync("test/fixtures/imports/prices-openpyxl.xlsx");
    const parsed = await parseImportFile(buffer, "xlsx", prices);

    expect(parsed.rows).toHaveLength(3);
    expect(parsed.rows[0]!.outcome).toEqual({
      ok: true,
      values: {
        // Still a string, still with its leading zero: the whole point.
        reference: "00123",
        label: "Espresso cup",
        amount_minor: 1250,
        currency: "EUR",
      },
    });

    // The fixture's date and boolean columns are not in this exporter, so they
    // are extras — ignored and named, by the same AC4 rule a CSV gets.
    expect(parsed.extraColumns).toEqual(["effective_from", "active"]);
  });

  it("surfaces a reader refusal as a keyed file error, not as a stack trace", async () => {
    const prices = defineImporter(
      {
        key: "test_parse.truncated",
        label: "Prices",
        exporterKey: KEY,
        permission: "content_types.edit",
        readOnly: ["reference"],
        match: { columns: ["reference"], find: async () => ({ kind: "none" as const }) },
        apply: async () => ({ action: "create" as const, recordId: "x", model: "ContentType" }),
        model: "ContentType",
      },
      exporter,
    );

    // A file whose upload did not finish. The ZIP reader's own key survives
    // the trip through `parse-file.ts` rather than being flattened into a
    // generic "bad file" — the key is what tells the operator to re-upload
    // rather than to go looking for a bad row.
    const truncated = readFileSync("test/fixtures/imports/prices-openpyxl.xlsx").subarray(0, 2048);
    await expect(parseImportFile(truncated, "xlsx", prices)).rejects.toMatchObject({
      key: "transfer.import.zip.not_an_archive",
    });
  });

  it("reads a LibreOffice file identically to an openpyxl one", async () => {
    // Same assertions, different writer. This is the pairing that caught the
    // `General` custom-format defect: openpyxl alone would have shipped it.
    const prices = defineImporter(
      {
        key: "test_parse.calc",
        label: "Prices",
        exporterKey: KEY,
        permission: "content_types.edit",
        readOnly: ["reference"],
        match: { columns: ["reference"], find: async () => ({ kind: "none" as const }) },
        apply: async () => ({ action: "create" as const, recordId: "x", model: "ContentType" }),
        model: "ContentType",
      },
      exporter,
    );

    const parsed = await parseImportFile(
      readFileSync("test/fixtures/imports/prices-libreoffice.xlsx"),
      "xlsx",
      prices,
    );
    expect(parsed.rows[0]!.outcome).toEqual({
      ok: true,
      values: { reference: "00123", label: "Espresso cup", amount_minor: 1250, currency: "EUR" },
    });
  });
});

describe("match columns: each of them, or any one (#1383)", () => {
  /** Two match columns, one read-only and one writable, as a customer's email and phone are. */
  const twoMatch = (anyOf?: boolean) =>
    defineImporter(
      {
        key: KEY,
        label: "Things",
        exporterKey: KEY,
        permission: "content_types.edit",
        readOnly: ["reference"],
        match: {
          columns: ["reference", "label"],
          ...(anyOf === undefined ? {} : { anyOf }),
          find: async () => ({ kind: "none" as const }),
        },
        apply: async () => ({ action: "create" as const, recordId: "x", model: "ContentType" }),
        model: "ContentType",
      },
      exporter,
    );
  const parse = (header: string, resolved: ResolvedImporter) =>
    parseImportFile(csv(`${header}\r\n`), "csv", resolved);

  it("by default a file owes every match column, as a composite key needs", async () => {
    for (const resolved of [twoMatch(), twoMatch(false)]) {
      await expect(parse("label,amount_minor,currency", resolved)).rejects.toMatchObject({
        key: "transfer.import.file.missing_match_columns",
        detail: "reference",
      });
      await expect(parse("reference,amount_minor,currency", resolved)).rejects.toMatchObject({
        key: "transfer.import.file.missing_columns",
        detail: "label",
      });
    }
  });

  it("declared `anyOf`, a file owes one of them, whichever", async () => {
    const resolved = twoMatch(true);
    expect((await parse("label,amount_minor,currency", resolved)).header).toEqual([
      "label",
      "amount_minor",
      "currency",
    ]);
    expect((await parse("reference,amount_minor,currency", resolved)).header).toEqual([
      "reference",
      "amount_minor",
      "currency",
    ]);
  });

  it("declared `anyOf`, a file with none of them is refused, and told every one it could carry", async () => {
    await expect(parse("amount_minor,currency", twoMatch(true))).rejects.toMatchObject({
      key: "transfer.import.file.missing_any_match_column",
      detail: "reference, label",
    });
  });

  it("declared `anyOf`, a writable column that names nothing is still owed", async () => {
    await expect(parse("reference,label,currency", twoMatch(true))).rejects.toMatchObject({
      key: "transfer.import.file.missing_columns",
      detail: "amount_minor",
    });
  });
});

describe("a column withheld from this operator (#758)", () => {
  /** The importer as an operator WITHOUT the amount's permission resolves it. */
  function withheld(): ResolvedImporter {
    const amount = importer.columns.filter((c) => c.key === "amount_minor" || c.key === "currency");
    const columns = importer.columns.filter((c) => !amount.includes(c));
    return {
      ...importer,
      columns,
      writableColumns: columns.filter((c) => !c.readOnly),
      withheldColumns: amount,
    };
  }

  it("is not required of their file", async () => {
    const parsed = await parseImportFile(
      csv("reference,label\r\n00123,Cup\r\n"),
      "csv",
      withheld(),
    );
    expect(parsed.rows[0]!.outcome).toEqual({
      ok: true,
      values: { reference: "00123", label: "Cup" },
    });
  });

  it("is REFUSED when their file carries it — by key or by label — never ignored", async () => {
    // Ignored, it would be an extra column, and the operator would believe the
    // amounts in it had been imported.
    for (const header of ["reference,label,amount_minor", "reference,label,Amount"]) {
      await expect(
        parseImportFile(csv(`${header}\r\n00123,Cup,1250\r\n`), "csv", withheld()),
      ).rejects.toMatchObject({
        key: "transfer.import.file.column_forbidden",
        detail: "amount_minor",
      });
    }
    await expect(
      parseImportFile(csv("reference,label,Amount\r\n00123,Cup,1250\r\n"), "csv", withheld()),
    ).rejects.toBeInstanceOf(ImportFileError);
  });
});
