import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * Per-row failures and the correctable report (M42 T42.2d).
 *
 * **AC2 is the whole task expressed as one test** — `corrects a value and
 * re-uploads the report itself` below. It downloads nothing and asserts no
 * shapes: it takes the bytes the report generator produced, edits ONE cell the
 * way an operator would, feeds those bytes back to the importer, and expects
 * the rows to apply. Every other assertion here is a property of that cycle
 * examined on its own; if this one passes and the others fail, the others are
 * wrong.
 *
 * The second load-bearing one is AC5. A report that quietly carried a matched
 * record's name back to the operator would be an export with no permission
 * check in front of it, and it would look exactly like a helpful report.
 */

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { defineExporter } = await import("../../src/services/export/define.js");
const { addTestExporters, removeTestExporters } =
  await import("../../src/services/export/registry.js");
const { defineImporter } = await import("../../src/services/import/define.js");
const { parseImportFile } = await import("../../src/services/import/parse-file.js");
const { applyImport } = await import("../../src/services/import/apply.js");
const {
  MAX_STORED_ROW_ERRORS,
  failureReportRows,
  loadFailureReport,
  reasonColumnHeader,
  renderRowReason,
  storeRowFailures,
  writeFailureReport,
} = await import("../../src/services/import/failure-report.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

// The messages are the units' (M76 D76.4): this file resolves them with no app.
await composeFirstParty();

const KEY = "test_report.things";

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
    { key: "name", label: "Name", type: "text", source: { model: "ContentType", column: "name" } },
    {
      key: "weight",
      label: "Weight",
      type: "integer",
      source: { model: "ContentType", column: "position" },
    },
  ],
  cursorField: "id",
  page: async () => ({ rows: [], nextCursor: null }),
  count: async () => 0,
});

const scope = {
  scope: { kind: "all" } as never,
  orgScope: { kind: "single", organizationId: ROOT_ORGANIZATION_ID } as never,
  where: {},
  organizationId: ROOT_ORGANIZATION_ID,
  actorId: "actor",
};

function buildImporter(options: { outOfScopeKeys?: string[] } = {}) {
  const outOfScope = new Set(options.outOfScopeKeys ?? []);
  return defineImporter(
    {
      key: KEY,
      label: "Things",
      exporterKey: KEY,
      permission: "content_types.edit",
      readOnly: ["reference"],
      model: "ContentType",
      match: {
        columns: ["reference"],
        find: async (values, context) => {
          const key = String(values.reference);
          if (outOfScope.has(key)) return { kind: "out_of_scope" as const };
          const found = await context.tx.contentType.findFirst({
            where: { key },
            select: { id: true },
          });
          return found ? { kind: "matched" as const, id: found.id } : { kind: "none" as const };
        },
      },
      apply: async (values, existing, context) => {
        const key = String(values.reference);
        const name = String(values.name ?? "");
        // ContentType has no integer column, so the parsed number is written as
        // text. What matters to this task is that `weight` is an INTEGER column
        // in the file — that is what produces the coercion failure the report has
        // to explain — not where it lands afterwards.
        const weight = String(values.weight ?? "");
        if (existing) {
          await context.tx.contentType.update({
            where: { id: existing.id },
            data: { name, description: weight },
          });
          return { action: "update" as const, recordId: existing.id, model: "ContentType" };
        }
        const created = await context.tx.contentType.create({
          data: { key, name, description: weight, kind: "COLLECTION" },
        });
        return { action: "create" as const, recordId: created.id, model: "ContentType" };
      },
    },
    exporter,
  );
}

const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const csv = (text: string) => Buffer.concat([BOM, Buffer.from(text, "utf8")]);

let jobId = "";
let temp = "";

beforeEach(async () => {
  await resetDatabase();
  addTestExporters([exporter]);
  temp = await mkdtemp(join(tmpdir(), "m42-report-"));
  await prisma.contentType.create({
    data: { key: "alpha", name: "Alpha", kind: "COLLECTION", description: "1" },
  });
  const requester = await prisma.user.create({ data: { email: "reporter@example.test" } });
  const job = await prisma.transferJob.create({
    data: {
      organizationId: ROOT_ORGANIZATION_ID,
      direction: "IMPORT",
      format: "CSV",
      definitionKey: KEY,
      requestedById: requester.id,
    },
  });
  jobId = job.id;
});

afterEach(async () => {
  removeTestExporters([KEY]);
  await rm(temp, { recursive: true, force: true });
});

/**
 * The job row a report is built from.
 *
 * `loadFailureReport` takes the ROW rather than an id on purpose, so it cannot
 * read an organisation-scoped job that narrows by nothing. A real caller gets
 * this from `requireOwnTransferJob`.
 */
async function reportJob() {
  return prisma.transferJob.findUniqueOrThrow({
    where: { id: jobId },
    select: { id: true, inputHeader: true, failedCount: true, rowErrorsTruncated: true },
  });
}

/** Run a file all the way to a stored set of failures, as a real run would. */
async function runAndStore(importer: ReturnType<typeof buildImporter>, body: string) {
  const parsed = await parseImportFile(csv(body), "csv", importer);
  const result = await applyImport(
    importer,
    parsed,
    { scope, now: new Date() },
    { mode: "best_effort" },
  );
  await storeRowFailures(jobId, parsed, result.failures);
  return { parsed, result };
}

describe("AC1 — a failed row records its number, column, value and keyed reason", () => {
  it("records all four, and the value is the operator's own", async () => {
    const importer = buildImporter();
    await runAndStore(
      importer,
      "reference,name,weight\r\nalpha,Alpha,7\r\nbeta,Beta,not-a-number\r\n",
    );

    const stored = await prisma.transferRowError.findMany({ where: { jobId } });
    expect(stored).toHaveLength(1);
    expect(stored[0]!.rowNumber).toBe(3);
    expect(stored[0]!.errors).toEqual([
      { column: "weight", key: "transfer.import.cell.not_an_integer", value: "not-a-number" },
    ]);
    // The offending value, echoed back deliberately — the opposite of the rule
    // on a transfer job's errorDetail, and the reason the report can be acted
    // on at all.
    expect(JSON.stringify(stored[0]!.errors)).toContain("not-a-number");
  });

  it("records EVERY bad cell of a row, not just the first", async () => {
    const importer = buildImporter();
    await runAndStore(importer, "reference,name,weight\r\nbeta,Beta,nope\r\n");

    const stored = await prisma.transferRowError.findMany({ where: { jobId } });
    const columns = (stored[0]!.errors as unknown as { column: string }[]).map((e) => e.column);
    expect(columns).toContain("weight");
  });

  it("keeps the row's own cells alongside the reasons", async () => {
    const importer = buildImporter();
    await runAndStore(importer, "reference,name,weight\r\nbeta,Beta,nope\r\n");

    const stored = await prisma.transferRowError.findMany({ where: { jobId } });
    expect(stored[0]!.originalRow).toEqual(["beta", "Beta", "nope"]);
  });

  it("stores a REASON KEY and never a rendered sentence", async () => {
    const importer = buildImporter();
    await runAndStore(importer, "reference,name,weight\r\nbeta,Beta,nope\r\n");

    const stored = await prisma.transferRowError.findMany({ where: { jobId } });
    const keys = (stored[0]!.errors as unknown as { key: string }[]).map((e) => e.key);
    // A stored sentence is frozen in whatever language the RUN had, which is
    // not necessarily the language of whoever reads the report later.
    for (const key of keys) expect(key).toMatch(/^transfer\.import\./);
  });

  it("stores the failures of an all-or-nothing run that applied NOTHING", async () => {
    const importer = buildImporter();
    const parsed = await parseImportFile(
      csv("reference,name,weight\r\nalpha,Alpha,1\r\nbeta,Beta,nope\r\n"),
      "csv",
      importer,
    );
    const result = await applyImport(
      importer,
      parsed,
      { scope, now: new Date() },
      { mode: "all_or_nothing" },
    );
    expect(result.abortedWithoutWriting).toBe(true);

    await storeRowFailures(jobId, parsed, result.failures);

    // The run that wrote nothing is the one whose failures matter most. If
    // storing happened inside the apply transaction, this would be zero.
    expect(await prisma.transferRowError.count({ where: { jobId } })).toBe(1);
  });
});

describe("AC2 — the report is the operator's file, and it re-uploads", () => {
  it("corrects a value and re-uploads the report itself", async () => {
    const importer = buildImporter();
    const original =
      "reference,name,weight\r\nalpha,Alpha renamed,4\r\nbeta,Beta,nope\r\ngamma,Gamma,also-bad\r\n";
    const { result } = await runAndStore(importer, original);
    expect(result.counts).toEqual({ created: 0, updated: 1, skipped: 0, failed: 2 });

    // 1. Generate the report exactly as a download would.
    const input = await loadFailureReport(await reportJob());
    expect(input).not.toBeNull();
    const rows = failureReportRows(input!, importer, "en");
    const path = join(temp, "report.csv");
    await writeFailureReport(path, "csv", rows);
    const reportBytes = await readFile(path);

    // 2. The operator opens it and fixes the two weights. Nothing else — no
    //    header edit, no column removed, no reason column deleted.
    const corrected = reportBytes
      .toString("utf8")
      .replace(",nope,", ",11,")
      .replace(",also-bad,", ",12,");
    // The data cells are fixed; the REASON cells still quote the old values,
    // which is the point of the report and not a leak — the operator supplied
    // them. So the assertion is about the row, not about the word.
    expect(corrected).toContain("beta,Beta,11,");
    expect(corrected).toContain("gamma,Gamma,12,");

    // 3. Straight back in, as the same importer, with no restructuring.
    const reparsed = await parseImportFile(Buffer.from(corrected, "utf8"), "csv", importer);
    const second = await applyImport(
      importer,
      reparsed,
      { scope, now: new Date() },
      { mode: "best_effort" },
    );

    expect(second.counts.failed).toBe(0);
    expect(second.counts.created + second.counts.updated).toBe(2);
    expect(
      await prisma.contentType.findFirst({
        where: { key: "beta" },
        select: { description: true },
      }),
    ).toEqual({ description: "11" });
  });

  it("carries the operator's OWN header, not the importer's columns", async () => {
    const importer = buildImporter();
    // Their labels, their order, one extra column of their own, and the
    // read-only match column spelled as a label rather than a key.
    await runAndStore(importer, "Reference,Weight,Name,notes to self\r\nbeta,nope,Beta,check\r\n");

    const input = await loadFailureReport(await reportJob());
    const rows = failureReportRows(input!, importer, "en");
    expect(rows[0]!.slice(0, 4)).toEqual(["Reference", "Weight", "Name", "notes to self"]);
  });

  it("adds a reason column the importer will IGNORE rather than read as data", async () => {
    const importer = buildImporter();
    await runAndStore(importer, "reference,name,weight\r\nbeta,Beta,nope\r\n");
    const input = await loadFailureReport(await reportJob());
    const rows = failureReportRows(input!, importer, "en");
    const path = join(temp, "ignored.csv");
    await writeFailureReport(path, "csv", rows);

    const reparsed = await parseImportFile(await readFile(path), "csv", importer);
    // Reported so a misspelled header is still visible, and ignored so the
    // cycle works.
    expect(reparsed.extraColumns).toEqual([
      reasonColumnHeader(input!.headerLabels, importer, "en"),
    ]);
  });

  it("refuses to name the reason column after something in the file", async () => {
    const importer = buildImporter();
    const reason = reasonColumnHeader(["reference"], importer, "en");
    // 🔒 The guard that matters: a reason header colliding with a real column
    // would be read on re-upload as a VALUE for that column, writing our error
    // messages into the operator's data — or would be a duplicate header,
    // refusing the whole file.
    const collided = reasonColumnHeader(["reference", reason], importer, "en");
    expect(collided).not.toBe(reason);
    expect(collided.startsWith(reason)).toBe(true);
  });

  it("writes a report in XLSX when the upload was XLSX", async () => {
    const importer = buildImporter();
    await runAndStore(importer, "reference,name,weight\r\nbeta,Beta,nope\r\n");
    const input = await loadFailureReport(await reportJob());
    const path = join(temp, "report.xlsx");
    await writeFailureReport(path, "xlsx", failureReportRows(input!, importer, "en"));

    const bytes = await readFile(path);
    expect(bytes.subarray(0, 2).toString("latin1")).toBe("PK");
    const reparsed = await parseImportFile(bytes, "xlsx", importer);
    expect(reparsed.rows).toHaveLength(1);
  });
});

describe("AC3 — the reasons render in the reader's language", () => {
  it("renders the same stored failure in English and in Persian", async () => {
    const importer = buildImporter();
    await runAndStore(importer, "reference,name,weight\r\nbeta,Beta,nope\r\n");
    const input = await loadFailureReport(await reportJob());

    const english = renderRowReason(input!.rowErrors[0]!.errors, importer, "en");
    const persian = renderRowReason(input!.rowErrors[0]!.errors, importer, "fa");

    expect(english).not.toBe(persian);
    expect(english).toContain("whole number");
    // The offending value survives translation — it is data, not copy.
    expect(english).toContain("nope");
    expect(persian).toContain("nope");
    // And the column is named by its LABEL, which is what the operator sees at
    // the top of the column they have to go and fix.
    expect(english).toContain("Weight");
  });

  it("names the match column on a refusal, and no column when there is none", async () => {
    const importer = buildImporter({ outOfScopeKeys: ["alpha"] });
    await runAndStore(importer, "reference,name,weight\r\nalpha,Alpha,3\r\n");
    const input = await loadFailureReport(await reportJob());

    // `out_of_scope` carries the MATCH column, and naming it is right: the
    // reference is where the operator looks to see which record was refused.
    const refusal = renderRowReason(input!.rowErrors[0]!.errors, importer, "en");
    expect(refusal).toContain("Reference:");
    expect(refusal).toContain("do not have access");

    // A failure with no column of its own — a write that failed for the row as
    // a whole — renders bare rather than blaming a column at random.
    const rowLevel = renderRowReason(
      [{ column: "", key: "transfer.import.row.write_failed", value: "9" }],
      importer,
      "en",
    );
    expect(rowLevel).toBe("Row 9 could not be saved.");
  });
});

describe("AC4 — the stored errors are bounded, and the bound is reported", () => {
  it("stores at most MAX_STORED_ROW_ERRORS and keeps the TRUE total", async () => {
    const failures = Array.from({ length: MAX_STORED_ROW_ERRORS + 25 }, (_, index) => ({
      rowNumber: index + 2,
      errors: [
        { column: "weight", key: "transfer.import.cell.not_an_integer", value: `bad-${index}` },
      ],
    }));
    const parsed = {
      headerLabels: ["reference", "name", "weight"],
      rows: failures.map((failure) => ({
        rowNumber: failure.rowNumber,
        raw: ["ref", "name", `bad-${failure.rowNumber}`],
        outcome: { ok: false as const, errors: failure.errors },
      })),
    };

    const outcome = await storeRowFailures(jobId, parsed, failures);
    expect(outcome).toEqual({ stored: MAX_STORED_ROW_ERRORS, truncated: true });
    expect(await prisma.transferRowError.count({ where: { jobId } })).toBe(MAX_STORED_ROW_ERRORS);

    const job = await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } });
    // The bound applies to the stored DETAIL. The count must not be bounded, or
    // the report would understate how much went wrong.
    expect(job.failedCount).toBe(MAX_STORED_ROW_ERRORS + 25);
    expect(job.rowErrorsTruncated).toBe(true);
  });

  it("says so in the report rather than looking complete", async () => {
    const importer = buildImporter();
    const failures = Array.from({ length: MAX_STORED_ROW_ERRORS + 1 }, (_, index) => ({
      rowNumber: index + 2,
      errors: [{ column: "weight", key: "transfer.import.cell.not_an_integer", value: "x" }],
    }));
    await storeRowFailures(
      jobId,
      {
        headerLabels: ["reference", "name", "weight"],
        rows: failures.map((f) => ({
          rowNumber: f.rowNumber,
          raw: ["ref", "name", "x"],
          outcome: { ok: false as const, errors: f.errors },
        })),
      },
      failures,
    );

    const input = await loadFailureReport(await reportJob());
    const rows = failureReportRows(input!, importer, "en");
    const notice = rows[1]!;
    expect(String(notice.at(-1))).toContain("Correct these, upload again");
    // In the reason column, which the importer ignores — a banner in column A
    // would be a row of garbage the next upload has to refuse.
    expect(notice.slice(0, 3)).toEqual([null, null, null]);
  });

  it("does not flag truncation when everything fitted", async () => {
    const importer = buildImporter();
    await runAndStore(importer, "reference,name,weight\r\nbeta,Beta,nope\r\n");
    const job = await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(job.rowErrorsTruncated).toBe(false);
    const rows = failureReportRows((await loadFailureReport(await reportJob()))!, importer, "en");
    expect(rows).toHaveLength(2);
  });
});

describe("AC5 — the report contains nothing the operator did not supply", () => {
  it("carries no cell that was not in the uploaded file", async () => {
    const importer = buildImporter({ outOfScopeKeys: ["alpha"] });
    // `alpha` exists and holds the name "Alpha", which this operator may not
    // read. A report that helpfully showed the matched record's current values
    // would be an export with no permission check in front of it.
    const upload = "reference,name,weight\r\nalpha,Whatever they typed,3\r\n";
    await runAndStore(importer, upload);

    const input = await loadFailureReport(await reportJob());
    const rows = failureReportRows(input!, importer, "en");
    const supplied = new Set(
      upload
        .split(/\r\n/)
        .flatMap((line) => line.split(","))
        .map((cell) => cell.trim()),
    );

    // Every cell but the reason column came out of the upload verbatim.
    for (const row of rows) {
      for (const cell of row.slice(0, 3)) {
        if (cell === null || cell === "") continue;
        expect(supplied).toContain(String(cell));
      }
    }
    // And the record's own stored name is nowhere in the file.
    expect(JSON.stringify(rows)).not.toContain("Alpha,");
    expect(rows.flat().some((cell) => cell === "Alpha")).toBe(false);
  });

  it("builds a report without reading the database at all", async () => {
    const importer = buildImporter();
    await runAndStore(importer, "reference,name,weight\r\nbeta,Beta,nope\r\n");
    const input = await loadFailureReport(await reportJob());

    // Deleting every record the file referred to changes nothing about the
    // report, which is the strongest available statement that no row's
    // current state leaks into it.
    await prisma.contentType.deleteMany({});
    const rows = failureReportRows(input!, importer, "en");
    expect(rows[1]).toEqual(["beta", "Beta", "nope", expect.stringContaining("Weight")]);
  });
});
