import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { snapshotDatabase, snapshotDiff } from "../helpers/db-snapshot.js";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * The apply phase and the failure policy (M42 T42.2c).
 *
 * Two assertions here carry more weight than the rest.
 *
 * **AC1** — all-or-nothing leaves the database unchanged — reuses the whole-database
 * `sum(xmin)` snapshot rather than trusting the reported status, because a mode
 * that REPORTS having written nothing while having written something is the
 * failure it exists to prevent, and the status is the one thing that cannot be
 * used to check it.
 *
 * **AC5** — a row outside the operator's scope is REFUSED and reported — is the
 * precedent's documented bug and has its own named test. Both wrong answers
 * look like success: a skip reports an import that did less than it said, and a
 * create forks somebody else's record.
 */

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { defineExporter } = await import("../../src/services/export/define.js");
const { addTestExporters, removeTestExporters } =
  await import("../../src/services/export/registry.js");
const { defineImporter } = await import("../../src/services/import/define.js");
const { parseImportFile } = await import("../../src/services/import/parse-file.js");
const { applyImport, ApplyRefused, ALL_OR_NOTHING_MAX_ROWS } =
  await import("../../src/services/import/apply.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { AppError } = await import("../../src/utils/app-error.js");

type ApplyRefusedType = InstanceType<typeof ApplyRefused>;

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

const KEY = "test_apply.things";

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

/**
 * The importer under test.
 *
 * `outOfScopeKeys` is how the test stands in for a real scope narrowing: those
 * references exist and this operator may not write them, which is exactly the
 * situation a cross-organisation grant produces.
 */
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
      validateRow: async (values) =>
        values.name === "INVALID"
          ? [{ column: "name", key: "transfer.import.cell.not_a_number", value: "INVALID" }]
          : [],
      apply: async (values, existing, context) => {
        const key = String(values.reference);
        const name = String(values.name ?? "");
        if (existing) {
          const current = await context.tx.contentType.findUniqueOrThrow({
            where: { id: existing.id },
            select: { name: true },
          });
          // A row whose values already match is a SKIP, not an update. This is
          // what makes a re-uploaded unmodified export report zero changes
          // rather than rewriting every row with identical data.
          if (current.name === name) {
            return { action: "skip" as const, recordId: existing.id, model: "ContentType" };
          }
          await context.tx.contentType.update({ where: { id: existing.id }, data: { name } });
          return { action: "update" as const, recordId: existing.id, model: "ContentType" };
        }
        const created = await context.tx.contentType.create({
          data: { key, name, kind: "COLLECTION" },
        });
        return { action: "create" as const, recordId: created.id, model: "ContentType" };
      },
    },
    exporter,
  );
}

const csv = (text: string) =>
  Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, "utf8")]);

async function parse(importer: ReturnType<typeof buildImporter>, body: string) {
  return parseImportFile(csv(`reference,name\r\n${body}`), "csv", importer);
}

beforeEach(async () => {
  await resetDatabase();
  addTestExporters([exporter]);
  await prisma.contentType.create({ data: { key: "alpha", name: "Alpha", kind: "COLLECTION" } });
  await prisma.contentType.create({ data: { key: "beta", name: "Beta", kind: "COLLECTION" } });
});

afterEach(() => removeTestExporters([KEY]));

describe("AC1 — all-or-nothing", () => {
  it("leaves the database PROVABLY unchanged when one row is invalid", async () => {
    const importer = buildImporter();
    const parsed = await parse(
      importer,
      "alpha,Alpha renamed\r\nzeta,Brand new\r\nbeta,INVALID\r\n",
    );

    const before = await snapshotDatabase();
    const result = await applyImport(
      importer,
      parsed,
      { scope, now: new Date() },
      {
        mode: "all_or_nothing",
      },
    );
    const after = await snapshotDatabase();

    // Not by trusting the reported status — the status is the thing that would
    // be lying if this mode were broken.
    expect(snapshotDiff(before, after)).toEqual([]);
    expect(result.abortedWithoutWriting).toBe(true);
    expect(result.counts).toEqual({ created: 0, updated: 0, skipped: 0, failed: 1 });
  });

  it("applies everything when every row is good", async () => {
    const importer = buildImporter();
    const parsed = await parse(importer, "alpha,Alpha renamed\r\nzeta,Brand new\r\n");
    const result = await applyImport(
      importer,
      parsed,
      { scope, now: new Date() },
      {
        mode: "all_or_nothing",
      },
    );

    expect(result.counts).toEqual({ created: 1, updated: 1, skipped: 0, failed: 0 });
    expect(await prisma.contentType.count()).toBe(3);
  });

  it("REFUSES a file too large to hold in one transaction, rather than timing out", async () => {
    // The honest resolution of the batching/boundary interaction: this mode
    // cannot commit partway without making its own promise false, so it bounds
    // what it will attempt and says so.
    const importer = buildImporter();
    const rows = Array.from(
      { length: ALL_OR_NOTHING_MAX_ROWS + 1 },
      (_, i) => `k-${i},Name ${i}`,
    ).join("\r\n");
    const parsed = await parse(importer, `${rows}\r\n`);

    await expect(
      applyImport(importer, parsed, { scope, now: new Date() }, { mode: "all_or_nothing" }),
    ).rejects.toBeInstanceOf(ApplyRefused);
  });

  it("🔴 F-250 — a refusal of the run is a 400 with its message key, not a 500", async () => {
    const importer = buildImporter();
    const rows = Array.from(
      { length: ALL_OR_NOTHING_MAX_ROWS + 1 },
      (_, i) => `k-${i},Name ${i}`,
    ).join("\r\n");
    const parsed = await parse(importer, `${rows}\r\n`);

    const refusal = await applyImport(
      importer,
      parsed,
      { scope, now: new Date() },
      { mode: "all_or_nothing" },
    ).catch((error: unknown) => error);

    // An `AppError` is what the error handler answers by status; a plain `Error`
    // reached the client as a 500.
    expect(refusal).toBeInstanceOf(AppError);
    expect(refusal).toMatchObject({ statusCode: 400, code: "BAD_REQUEST" });
    expect((refusal as ApplyRefusedType).messageKey).toBe((refusal as ApplyRefusedType).key);
  });
});

describe("AC2 — best-effort reconciles exactly with what changed", () => {
  it("applies the good rows, reports the bad, and the counts match the database", async () => {
    const importer = buildImporter();
    const parsed = await parse(
      importer,
      "alpha,Alpha renamed\r\nbeta,INVALID\r\nzeta,Brand new\r\nyota,INVALID\r\n",
    );

    const typesBefore = await prisma.contentType.count();
    const result = await applyImport(
      importer,
      parsed,
      { scope, now: new Date() },
      {
        mode: "best_effort",
      },
    );

    expect(result.counts).toEqual({ created: 1, updated: 1, skipped: 0, failed: 2 });
    expect(result.failures.map((f) => f.rowNumber)).toEqual([3, 5]);

    // The reconciliation, done against the database rather than against the
    // report: created + 0 is the row delta, and the renamed row really is
    // renamed.
    expect(await prisma.contentType.count()).toBe(typesBefore + result.counts.created);
    expect((await prisma.contentType.findFirstOrThrow({ where: { key: "alpha" } })).name).toBe(
      "Alpha renamed",
    );
    // And the row that failed was NOT partially applied.
    expect((await prisma.contentType.findFirstOrThrow({ where: { key: "beta" } })).name).toBe(
      "Beta",
    );
  });
});

describe("AC5 — a row outside scope is REFUSED, never skipped and never created", () => {
  it("reports it as a failure and creates nothing", async () => {
    // The precedent's documented bug, in its own test. Both wrong answers look
    // like success: a skip reports an import that did less than it said, and a
    // create forks a record belonging to somebody else.
    const importer = buildImporter({ outOfScopeKeys: ["gamma"] });
    const parsed = await parse(importer, "alpha,Alpha renamed\r\ngamma,Should not happen\r\n");

    const before = await prisma.contentType.count();
    const result = await applyImport(
      importer,
      parsed,
      { scope, now: new Date() },
      {
        mode: "best_effort",
      },
    );

    // REFUSED — counted as a failure, not as a skip.
    expect(result.counts.failed).toBe(1);
    expect(result.counts.skipped).toBe(0);
    expect(result.failures[0]).toMatchObject({
      rowNumber: 3,
      errors: [{ key: "transfer.import.row.out_of_scope", value: "gamma" }],
    });

    // And NOT created. This is the assertion that separates "refused" from the
    // other failure mode: a create would have made a second `gamma`.
    expect(await prisma.contentType.count()).toBe(before + 0);
    expect(await prisma.contentType.findFirst({ where: { key: "gamma" } })).toBeNull();
  });

  it("aborts the whole run in all-or-nothing mode", async () => {
    const importer = buildImporter({ outOfScopeKeys: ["gamma"] });
    const parsed = await parse(importer, "alpha,Alpha renamed\r\ngamma,Should not happen\r\n");

    const before = await snapshotDatabase();
    const result = await applyImport(
      importer,
      parsed,
      { scope, now: new Date() },
      {
        mode: "all_or_nothing",
      },
    );
    expect(snapshotDiff(before, await snapshotDatabase())).toEqual([]);
    expect(result.abortedWithoutWriting).toBe(true);
  });
});

describe("AC3 — the match rule makes a re-upload idempotent", () => {
  it("creates nothing new and reports SKIPS on an unmodified re-upload", async () => {
    const importer = buildImporter();
    const body = "alpha,Alpha renamed\r\nzeta,Brand new\r\n";

    const first = await applyImport(
      importer,
      await parse(importer, body),
      { scope, now: new Date() },
      { mode: "best_effort" },
    );
    expect(first.counts).toEqual({ created: 1, updated: 1, skipped: 0, failed: 0 });

    const countAfterFirst = await prisma.contentType.count();
    const second = await applyImport(
      importer,
      await parse(importer, body),
      { scope, now: new Date() },
      { mode: "best_effort" },
    );

    // Zero updates, not "two updates that happened to write the same values":
    // the difference is a change history full of noise versus a clean one.
    expect(second.counts).toEqual({ created: 0, updated: 0, skipped: 2, failed: 0 });
    expect(await prisma.contentType.count()).toBe(countAfterFirst);
    expect(second.touched).toEqual([]);
  });
});

describe("AC4 — an interrupted apply resumes without redoing work", () => {
  it("skips rows an earlier run committed", async () => {
    const importer = buildImporter();
    const body = "alpha,Alpha renamed\r\nzeta,Brand new\r\nomega,Also new\r\n";

    // The first run gets through row 2 and stops.
    const partial = await applyImport(
      importer,
      { ...(await parse(importer, body)), rows: (await parse(importer, body)).rows.slice(0, 1) },
      { scope, now: new Date() },
      { mode: "best_effort" },
    );
    expect(partial.appliedThroughRow).toBe(2);

    // The resume applies only what is past that point.
    const resumed = await applyImport(
      importer,
      await parse(importer, body),
      { scope, now: new Date() },
      { mode: "best_effort", resumeAfterRow: partial.appliedThroughRow },
    );

    expect(resumed.counts).toEqual({ created: 2, updated: 0, skipped: 0, failed: 0 });
    // Row 2 was not touched a second time — it is absent from the ledger.
    expect(resumed.touched.map((t) => t.rowNumber)).toEqual([3, 4]);
  });
});

describe("AC6 and AC7 — progress, and the default mode", () => {
  it("reports progress in bounded steps rather than per row", async () => {
    const importer = buildImporter();
    const rows = Array.from({ length: 450 }, (_, i) => `k-${i},Name ${i}`).join("\r\n");
    const parsed = await parse(importer, `${rows}\r\n`);

    const seen: number[] = [];
    await applyImport(
      importer,
      parsed,
      { scope, now: new Date() },
      { mode: "best_effort", onProgress: async (p) => void seen.push(p) },
    );

    // 450 rows: two batch boundaries plus the final call. Asserted as a COUNT
    // rather than by watching the number move, because per-row progress turns
    // an import into a write storm against its own job row.
    expect(seen.length).toBeLessThanOrEqual(4);
    expect(seen.at(-1)).toBe(100);
  });

  it("defaults to the SAFER mode when none is given (AC7)", async () => {
    // There is no third accidental behaviour: an operator who did not think
    // about the mode gets the one that cannot half-apply a file.
    const importer = buildImporter();
    const parsed = await parse(importer, "alpha,Alpha renamed\r\nbeta,INVALID\r\n");

    const before = await snapshotDatabase();
    const result = await applyImport(importer, parsed, { scope, now: new Date() });

    expect(result.mode).toBe("all_or_nothing");
    expect(snapshotDiff(before, await snapshotDatabase())).toEqual([]);
  });
});
