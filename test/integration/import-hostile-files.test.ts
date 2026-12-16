import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Hostile-file handling (M42 T42.2f).
 *
 * An endpoint that accepts a file from a human and writes to production data is
 * the highest-risk surface in the back office, and the precedent hands the file
 * straight to the spreadsheet library. Every case here is a file committed to
 * the repository, because a guard tested against a file constructed in the test
 * is a guard tested against the author's idea of the attack.
 *
 * ⚠️ **AC4's wording is superseded by D42.6 and its PURPOSE is met.** It asks
 * that formula characters be "neutralised on ingest". Taken literally that
 * stores `'=SUM(A1)` — an apostrophe in a company name that nobody typed — and
 * makes the lossless round trip of T42.3d AC1 impossible, because every trip
 * through the pair would add another apostrophe. The attack does not land in
 * this process: a cell beginning `=` is inert text here and becomes a formula
 * on the machine of whoever opens the EXPORT. So the guard is reversible and
 * runs the other way: ingest deneutralises, storage holds the true value, egress
 * neutralises. AC4's stated purpose — a formula cannot propagate to an exported
 * file — is asserted below in full.
 */

const FIXTURES = join(import.meta.dirname, "../fixtures/imports");
const fixture = (name: string) => readFile(join(FIXTURES, name));

const { readXlsx, XlsxReadError, DEFAULT_XLSX_LIMITS } =
  await import("../../src/lib/spreadsheet/xlsx-reader.js");
const { DEFAULT_ZIP_LIMITS } = await import("../../src/lib/spreadsheet/zip-reader.js");
const { readCsv, CsvReadError } = await import("../../src/lib/spreadsheet/csv-reader.js");
const { neutralise, denutralise } = await import("../../src/lib/spreadsheet/formula-guard.js");
const { enforcePolicy } = await import("../../src/services/media/policy-enforcement.js");
const { systemPolicies, POLICY_KEY, MAX_IMPORT_FILE_BYTES } =
  await import("../../src/services/media/policy-defaults.js");
const { resolvePolicy } = await import("../../src/services/media/upload-policy.js");
const { MediaTooLargeError, ValidationError } = await import("../../src/utils/app-error.js");

/** The seeded import policy, resolved without touching the database. */
function importPolicy() {
  const spec = systemPolicies().find((policy) => policy.key === POLICY_KEY.ImportFile)!;
  return resolvePolicy({
    id: "upl_import_file",
    key: spec.key,
    name: spec.name,
    description: spec.description,
    minFiles: spec.minFiles,
    maxFiles: spec.maxFiles,
    minBytes: spec.minBytes,
    maxBytes: spec.maxBytes,
    kindMaxBytes: spec.kindMaxBytes,
    allowedMimeTypes: spec.allowedMimeTypes,
    allowedExtensions: spec.allowedExtensions,
    allowedKinds: spec.allowedKinds,
    isPrivate: spec.isPrivate,
    renditionSet: spec.renditionSet,
  } as never);
}

describe("AC1 — the policy bounds the file BEFORE anything parses it", () => {
  it("refuses a file past the size ceiling", () => {
    const policy = importPolicy();
    expect(() =>
      enforcePolicy(policy, {
        bytes: Buffer.alloc(MAX_IMPORT_FILE_BYTES + 1, 0x61),
        declaredMime: "text/csv",
        originalName: "big.csv",
      }),
    ).toThrow(MediaTooLargeError);
  });

  it("refuses a type the policy does not allow, whatever it is called", async () => {
    const policy = importPolicy();
    // A real PNG renamed `.csv`. The BYTES decide, which is why renaming does
    // not help.
    const png = Buffer.from(
      "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489",
      "hex",
    );
    expect(() =>
      enforcePolicy(policy, {
        bytes: png,
        declaredMime: "text/csv",
        originalName: "sneaky.csv",
      }),
    ).toThrow();
    // And the same bytes honestly declared are refused by type.
    expect(() =>
      enforcePolicy(policy, {
        bytes: png,
        declaredMime: "image/png",
        originalName: "honest.png",
      }),
    ).toThrow();
  });

  it("refuses an empty file at the gate rather than three layers in", () => {
    expect(() =>
      enforcePolicy(importPolicy(), {
        bytes: Buffer.alloc(0),
        declaredMime: "text/csv",
        originalName: "empty.csv",
      }),
    ).toThrow(ValidationError);
  });

  it("accepts an ordinary spreadsheet of each format", async () => {
    const policy = importPolicy();
    expect(
      enforcePolicy(policy, {
        bytes: await fixture("prices-openpyxl.xlsx"),
        declaredMime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        originalName: "prices.xlsx",
      }).kind,
    ).toBe("RAW");
    expect(
      enforcePolicy(policy, {
        bytes: Buffer.from("reference,name\r\na,b\r\n"),
        // What a browser actually sends for a .csv more often than text/csv.
        declaredMime: "text/plain",
        originalName: "prices.csv",
      }).kind,
    ).toBe("RAW");
  });
});

describe("AC2 — a decompression bomb is refused without being expanded", () => {
  it("refuses on the RATIO, proven by changing only the ratio", async () => {
    const bomb = await fixture("bomb.xlsx");

    await expect(readXlsx(bomb)).rejects.toThrow(XlsxReadError);
    await expect(readXlsx(bomb)).rejects.toMatchObject({
      key: "transfer.import.zip.ratio_exceeded",
    });

    // The control that makes the assertion mean something: the SAME archive,
    // read with a ratio limit above its ratio, is READ. So what refused it above
    // is the ratio and not some other property of the file — which is the only
    // way to know the bomb guard is what fired.
    await expect(readXlsx(bomb, { ...DEFAULT_ZIP_LIMITS, maxRatio: 5000 })).resolves.toMatchObject({
      name: "S",
    });
  });

  it("refuses a truncated archive with a keyed error rather than a crash", async () => {
    await expect(readXlsx(await fixture("truncated.xlsx"))).rejects.toMatchObject({
      key: expect.stringMatching(/^transfer\.import\.zip\./),
    });
  });
});

describe("AC3 — an enormous cell is refused rather than buffered", () => {
  // ⚠️ `huge-cell.xlsx` holds INCOMPRESSIBLE text on purpose. The first version
  // was 70 KiB of one repeated character, which the ZIP ratio guard refused
  // before the cell bound was ever consulted — so the test passed while
  // asserting nothing about the cell bound at all. The fixture is a sha256
  // chain, so it stays deterministic while compressing at about 1.8:1.
  it("refuses a single oversized cell in a workbook", async () => {
    await expect(readXlsx(await fixture("huge-cell.xlsx"))).rejects.toMatchObject({
      key: "transfer.import.xlsx.cell_too_large",
    });
  });

  it("reads the same workbook when the bound is raised, so the BOUND is the refusal", async () => {
    const sheet = await readXlsx(await fixture("huge-cell.xlsx"), DEFAULT_ZIP_LIMITS, {
      ...DEFAULT_XLSX_LIMITS,
      maxCellBytes: 128 * 1024,
    });
    expect(sheet.rows).toHaveLength(2);
  });

  it("applies the same bound to CSV, at the same number", () => {
    const giant = "x".repeat(DEFAULT_XLSX_LIMITS.maxCellBytes + 1);
    expect(() => readCsv(Buffer.from(`reference\r\n${giant}\r\n`))).toThrow(CsvReadError);
    // The two formats agree, because an operator told their file has too large
    // a cell should get the same answer whichever way they saved it.
    expect(DEFAULT_XLSX_LIMITS.maxCellBytes).toBe(64 * 1024);
  });
});

describe("AC4 — a formula cannot propagate to an exported file (D42.6)", () => {
  it("stores what the operator meant and neutralises on the way OUT", async () => {
    const rows = readCsv(await fixture("formulas.csv"));
    const values = rows.slice(1).map((row) => row[1]!);

    // Ingest: the value is what they meant, with no apostrophe nobody typed.
    const ingested = values.map(denutralise);
    expect(ingested).toEqual(["=cmd|'/c calc'!A0", "+1234", "@SUM(A1)", "-500"]);

    // Egress: every one of them is inert when the export is opened.
    for (const value of ingested) {
      const written = neutralise(value);
      expect(written.startsWith("'")).toBe(true);
      expect(/^[=+\-@\t\r]/.test(written)).toBe(false);
    }
  });

  it("round-trips without accumulating apostrophes, which one-way escaping cannot", () => {
    // The reason the guard is reversible rather than the usual prefix: T42.3d
    // AC1 needs an unmodified export re-imported to change nothing, and a
    // one-way escape adds a character on every trip.
    let value = "-500";
    for (let trip = 0; trip < 5; trip += 1) value = denutralise(neutralise(value));
    expect(value).toBe("-500");

    // And an apostrophe the operator typed themselves survives, which is the
    // case that makes the escape unambiguous rather than merely reversible.
    let typed = "'-5";
    for (let trip = 0; trip < 5; trip += 1) typed = denutralise(neutralise(typed));
    expect(typed).toBe("'-5");
  });
});

describe("AC5 — every malformed case is a keyed error", () => {
  it("refuses a file that is not UTF-8 rather than guessing an encoding", async () => {
    const latin1 = await fixture("latin1.csv");
    expect(() => readCsv(latin1)).toThrow(CsvReadError);
    try {
      readCsv(latin1);
    } catch (error) {
      expect((error as InstanceType<typeof CsvReadError>).key).toBe(
        "transfer.import.csv.encoding_not_utf8",
      );
    }
  });

  it("gives every hostile fixture a KEY and never a stack trace", async () => {
    const cases: [string, () => Promise<unknown>][] = [
      ["bomb.xlsx", async () => readXlsx(await fixture("bomb.xlsx"))],
      ["huge-cell.xlsx", async () => readXlsx(await fixture("huge-cell.xlsx"))],
      ["truncated.xlsx", async () => readXlsx(await fixture("truncated.xlsx"))],
    ];
    for (const [name, run] of cases) {
      await expect(run(), name).rejects.toMatchObject({
        key: expect.stringMatching(/^transfer\.import\./),
      });
    }
  });
});
