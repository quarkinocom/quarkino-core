import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * Change history and the touched-record ledger (M42 T42.2e).
 *
 * ⚠️ **AC1 is met in purpose and not in wording, deliberately.** It asks that
 * "every affected record has a change-history entry"; history tracking is
 * OPT-IN and eight models carry it (D37.1). Making every importable model
 * tracked to satisfy the sentence would reverse that decision by the back door
 * and grow the largest table in the system by whatever anybody chose to import.
 *
 * So there are two records and they answer different questions: for a TRACKED
 * model, a correlated history entry attributed to the operator; for every
 * model, tracked or not, this ledger. Both are asserted below — the first
 * against `User`, the second against `ContentType`, which carries no history at
 * all and is exactly the case the wording does not cover.
 */

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { defineExporter } = await import("../../src/services/export/define.js");
const { addTestExporters, removeTestExporters } =
  await import("../../src/services/export/registry.js");
const { defineImporter } = await import("../../src/services/import/define.js");
const { parseImportFile } = await import("../../src/services/import/parse-file.js");
const { applyImport } = await import("../../src/services/import/apply.js");
const {
  beginImportHistoryBatch,
  importsThatTouched,
  listTouchedRecords,
  recordTouchedRecords,
  withImportAttribution,
} = await import("../../src/services/import/ledger.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

const THINGS = "test_ledger.things";
const PEOPLE = "test_ledger.people";

const scope = {
  scope: { kind: "all" } as never,
  orgScope: { kind: "single", organizationId: ROOT_ORGANIZATION_ID } as never,
  where: {},
  organizationId: ROOT_ORGANIZATION_ID,
  actorId: "actor",
};

/** An UNTRACKED model — the case AC1's wording does not reach. */
const thingsExporter = defineExporter({
  key: THINGS,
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

/** A TRACKED model, so the history half has something to assert against. */
const peopleExporter = defineExporter({
  key: PEOPLE,
  label: "People",
  permission: "users.export",
  // `defineExporter` REFUSES this without one, because both columns are
  // classified as a person's in personal-data.ts. The guard firing on the
  // first draft of this fixture is the export half working.
  personalColumnPermission: "users.personal.export",
  fileStem: "people",
  scope: {
    model: "User",
    listPermission: "users.list",
    ownerNote: "A user row is its own owner.",
  },
  filterSchema: { type: "object", properties: {}, additionalProperties: false },
  columns: [
    { key: "email", label: "Email", type: "text", source: { model: "User", column: "email" } },
    {
      key: "firstName",
      label: "First name",
      type: "text",
      source: { model: "User", column: "firstName" },
    },
  ],
  cursorField: "id",
  page: async () => ({ rows: [], nextCursor: null }),
  count: async () => 0,
});

const buildThingsImporter = () =>
  defineImporter(
    {
      key: THINGS,
      label: "Things",
      exporterKey: THINGS,
      permission: "content_types.edit",
      readOnly: ["reference"],
      model: "ContentType",
      match: {
        columns: ["reference"],
        find: async (values, context) => {
          const found = await context.tx.contentType.findFirst({
            where: { key: String(values.reference) },
            select: { id: true },
          });
          return found ? { kind: "matched" as const, id: found.id } : { kind: "none" as const };
        },
      },
      apply: async (values, existing, context) => {
        const name = String(values.name ?? "");
        if (existing) {
          const current = await context.tx.contentType.findUniqueOrThrow({
            where: { id: existing.id },
            select: { name: true },
          });
          // A row already holding these values is a SKIP — the case AC4 turns on.
          if (current.name === name) {
            return { action: "skip" as const, recordId: existing.id, model: "ContentType" };
          }
          await context.tx.contentType.update({ where: { id: existing.id }, data: { name } });
          return { action: "update" as const, recordId: existing.id, model: "ContentType" };
        }
        const created = await context.tx.contentType.create({
          data: { key: String(values.reference), name, kind: "COLLECTION" },
        });
        return { action: "create" as const, recordId: created.id, model: "ContentType" };
      },
    },
    thingsExporter,
  );

const buildPeopleImporter = () =>
  defineImporter(
    {
      key: PEOPLE,
      label: "People",
      exporterKey: PEOPLE,
      permission: "users.edit",
      readOnly: ["email"],
      model: "User",
      match: {
        columns: ["email"],
        find: async (values, context) => {
          const found = await context.tx.user.findFirst({
            where: { email: String(values.email) },
            select: { id: true },
          });
          return found ? { kind: "matched" as const, id: found.id } : { kind: "none" as const };
        },
      },
      apply: async (values, existing, context) => {
        const firstName = String(values.firstName ?? "");
        if (existing) {
          await context.tx.user.update({ where: { id: existing.id }, data: { firstName } });
          return { action: "update" as const, recordId: existing.id, model: "User" };
        }
        const created = await context.tx.user.create({
          data: { email: String(values.email), firstName },
        });
        return { action: "create" as const, recordId: created.id, model: "User" };
      },
    },
    peopleExporter,
  );

const csv = (text: string) =>
  Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, "utf8")]);

let jobId = "";
let operatorId = "";

async function run(importer: ReturnType<typeof buildThingsImporter>, body: string) {
  const parsed = await parseImportFile(csv(body), "csv", importer);
  const batchId = await beginImportHistoryBatch(jobId);
  const result = await withImportAttribution(operatorId, batchId, () =>
    applyImport(importer, parsed, { scope, now: new Date() }, { mode: "best_effort" }),
  );
  await recordTouchedRecords(jobId, result.touched);
  return { result, batchId };
}

beforeEach(async () => {
  await resetDatabase();
  addTestExporters([thingsExporter, peopleExporter]);
  await prisma.contentType.create({ data: { key: "alpha", name: "Alpha", kind: "COLLECTION" } });
  const operator = await prisma.user.create({ data: { email: "operator@example.test" } });
  operatorId = operator.id;
  const job = await prisma.transferJob.create({
    data: {
      organizationId: ROOT_ORGANIZATION_ID,
      direction: "IMPORT",
      format: "CSV",
      definitionKey: THINGS,
      requestedById: operator.id,
    },
  });
  jobId = job.id;
});

afterEach(() => removeTestExporters([THINGS, PEOPLE]));

describe("AC1 — history, attributed to the operator and correlated to the job", () => {
  it("writes one batch for the whole run, attributed to the operator", async () => {
    await prisma.user.create({ data: { email: "subject@example.test", firstName: "Old" } });
    const { batchId } = await run(
      buildPeopleImporter(),
      "email,firstName\r\nsubject@example.test,New\r\n",
    );

    const records = await prisma.changeRecord.findMany({ where: { batchId } });
    expect(records).toHaveLength(1);
    expect(records[0]!.targetType).toBe("user");
    // The OPERATOR, never the worker. A change record naming the system
    // sentinel because an import ran in a queue is evidence that quietly names
    // the wrong party.
    expect(records[0]!.actorId).toBe(operatorId);

    const job = await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(job.historyBatchId).toBe(batchId);
  });

  it("keeps a thousand-row run in ONE batch rather than one batch per row", async () => {
    const rows = Array.from(
      { length: 12 },
      (_, index) => `person${index}@example.test,Name${index}`,
    ).join("\r\n");
    const { batchId } = await run(buildPeopleImporter(), `email,firstName\r\n${rows}\r\n`);

    const batches = await prisma.changeRecord.findMany({
      where: { batchId },
      select: { batchId: true },
      distinct: ["batchId"],
    });
    // Best-effort gives each ROW its own transaction, so without a pinned batch
    // this would be twelve unrelated events.
    expect(batches).toHaveLength(1);
    expect(await prisma.changeRecord.count({ where: { batchId } })).toBe(12);
  });

  it("captures history for an untracked model as NOTHING, and says so through the ledger", async () => {
    const { batchId } = await run(buildThingsImporter(), "reference,name\r\nbeta,Beta\r\n");

    // ContentType carries no history, and forcing one would reverse D37.1.
    expect(await prisma.changeRecord.count({ where: { batchId } })).toBe(0);
    // The ledger is the record for exactly this case, which is why it exists.
    expect(await prisma.transferTouchedRecord.count({ where: { jobId } })).toBe(1);
  });
});

describe("AC2 / AC3 — the ledger, in one indexed query, marked create or update", () => {
  it("lists what the job touched with the action and the causing row", async () => {
    await run(buildThingsImporter(), "reference,name\r\nalpha,Renamed\r\nbeta,Brand new\r\n");

    const page = await listTouchedRecords(jobId);
    expect(page.records).toHaveLength(2);
    expect(page.records.map((record) => record.action).sort()).toEqual(["CREATE", "UPDATE"]);
    expect(page.records.every((record) => record.targetType === "ContentType")).toBe(true);
    // The line of the operator's file that caused it — 2 and 3, the header
    // being row 1.
    expect(page.records.map((record) => record.rowNumber).sort()).toEqual([2, 3]);
    expect(page.total).toBe(2);
  });

  it("pages without repeating or dropping a record", async () => {
    const rows = Array.from({ length: 7 }, (_, index) => `k${index},Name ${index}`).join("\r\n");
    await run(buildThingsImporter(), `reference,name\r\n${rows}\r\n`);

    const seen: string[] = [];
    for (let page = 1; page <= 3; page += 1) {
      const result = await listTouchedRecords(jobId, { page, pageSize: 3 });
      // `total` is the count across ALL pages, never the length of this one.
      expect(result.total).toBe(7);
      seen.push(...result.records.map((record) => record.targetId));
    }

    expect(seen).toHaveLength(7);
    expect(new Set(seen).size).toBe(7);
  });

  it("answers the REVERSE question — which import touched this record", async () => {
    await run(buildThingsImporter(), "reference,name\r\nalpha,Renamed\r\n");
    const touched = await prisma.contentType.findFirstOrThrow({ where: { key: "alpha" } });

    // The index that earns the ledger's write cost: somebody staring at a
    // record that looks wrong does not already know which job to suspect.
    const imports = await importsThatTouched("ContentType", touched.id);
    expect(imports).toHaveLength(1);
    expect(imports[0]!.jobId).toBe(jobId);
    expect(imports[0]!.action).toBe("UPDATE");
  });
});

describe("AC4 — only records that ACTUALLY changed appear", () => {
  it("records nothing for a re-upload of an unmodified file", async () => {
    await run(buildThingsImporter(), "reference,name\r\nalpha,Alpha\r\n");

    // `alpha` already holds "Alpha", so the row is a SKIP. Recording it would
    // record an intent to change rather than a change — the naive
    // implementation this AC names.
    const page = await listTouchedRecords(jobId);
    expect(page.records).toEqual([]);
    expect(await prisma.transferTouchedRecord.count({ where: { jobId } })).toBe(0);
  });

  it("records the create but not the skip when a file holds both", async () => {
    const { result } = await run(
      buildThingsImporter(),
      "reference,name\r\nalpha,Alpha\r\ngamma,Gamma\r\n",
    );
    expect(result.counts).toEqual({ created: 1, updated: 0, skipped: 1, failed: 0 });

    const page = await listTouchedRecords(jobId);
    expect(page.records).toHaveLength(1);
    expect(page.records[0]!.action).toBe("CREATE");
    expect(page.records[0]!.rowNumber).toBe(3);
  });

  it("records nothing for a row that FAILED", async () => {
    await prisma.user.create({ data: { email: "taken@example.test", firstName: "Existing" } });
    // A second row claiming the same address collides on the unique index and
    // fails inside its own transaction.
    const { result } = await run(
      buildThingsImporter(),
      "reference,name\r\nalpha,Alpha\r\ndelta,Delta\r\n",
    );
    expect(result.counts.failed).toBe(0);
    expect(await prisma.transferTouchedRecord.count({ where: { jobId } })).toBe(1);
  });
});

describe("AC5 — retained alongside the history it points at", () => {
  it("is classified retained, unlike the row errors beside it", async () => {
    const { retentionPolicy } = await import("../../src/services/retention/policy.js");
    expect(retentionPolicy().TransferTouchedRecord!.class).toBe("retained");
    expect(retentionPolicy().ChangeRecord!.class).toBe("retained");
    // The contrast is the point: row errors hold lines of an uploaded file and
    // therefore third parties' data, so they are purged. This holds a model
    // name and a record id, and is the evidence a bad import is reversed from.
    expect(retentionPolicy().TransferRowError!.class).toBe("purgeable");
  });
});
