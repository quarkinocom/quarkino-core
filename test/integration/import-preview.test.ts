import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { snapshotDatabase, snapshotDiff } from "../helpers/db-snapshot.js";

/**
 * The preview phase (M42 T42.2b).
 *
 * ## AC1 is the whole test, and its INSTRUMENT is the point
 *
 * "Preview writes nothing" is asserted against a whole-database snapshot of
 * every table's row count **and** its `sum(xmin)` — the transaction ids that
 * last wrote each row. That second half is not decoration:
 *
 * > A row COUNT cannot see an upsert that updated an existing row. This project
 * > has had that exact assertion pass against code that demonstrably wrote,
 * > twice.
 *
 * So the sabotage below is deliberately an UPDATE rather than an insert. An
 * insert would fail a counting assertion too and would therefore prove nothing
 * about whether this instrument is better than the one it replaces.
 */

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { defineExporter } = await import("../../src/services/export/define.js");
const { addTestExporters, removeTestExporters } =
  await import("../../src/services/export/registry.js");
const { defineImporter } = await import("../../src/services/import/define.js");
const { parseImportFile } = await import("../../src/services/import/parse-file.js");
const { previewImport, recordPreview, checkPreview, PREVIEW_TTL_MS } =
  await import("../../src/services/import/preview.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

const KEY = "test_preview.things";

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

/** A scope object shaped like the export gate produces; preview only reads it. */
const scope = {
  scope: { kind: "all" } as never,
  orgScope: { kind: "single", organizationId: ROOT_ORGANIZATION_ID } as never,
  where: {},
  organizationId: ROOT_ORGANIZATION_ID,
  actorId: "actor",
};

/**
 * The importer under test. `find` matches an existing ContentType by key —
 * a plain read, which is what a well-behaved match rule does.
 */
function buildImporter(options: { sabotage?: boolean } = {}) {
  return defineImporter(
    {
      key: KEY,
      label: "Things",
      exporterKey: KEY,
      permission: "content_types.edit",
      readOnly: ["reference"],
      match: {
        columns: ["reference"],
        find: async (values, context) => {
          if (options.sabotage) {
            // THE SABOTAGE, and its shape matters. This UPDATES a row that
            // already exists — the "helper that touches a related record on the
            // way" the breakdown warns about. A row count is identical
            // afterwards, so only the xmin half of the snapshot can see it.
            await context.tx.contentType.updateMany({
              where: { key: String(values.reference) },
              data: { name: "touched by preview" },
            });
          }
          const found = await context.tx.contentType.findFirst({
            where: { key: String(values.reference) },
            select: { id: true },
          });
          return found ? { kind: "matched" as const, id: found.id } : { kind: "none" as const };
        },
      },
      // A REAL apply that really writes. The preview runs it inside the
      // transaction it always rolls back, so this is what makes AC1's snapshot
      // assertion worth something: the phase genuinely attempts a create and two
      // updates, and the database still shows no write afterwards. A stub that
      // returned an action without touching anything would assert that a preview
      // which does nothing writes nothing.
      apply: async (values, existing, context) => {
        const name = String(values.name ?? "");
        if (existing) {
          await context.tx.contentType.update({ where: { id: existing.id }, data: { name } });
          return { action: "update" as const, recordId: existing.id, model: "ContentType" };
        }
        const created = await context.tx.contentType.create({
          data: { key: String(values.reference), name, kind: "COLLECTION" },
        });
        return { action: "create" as const, recordId: created.id, model: "ContentType" };
      },
      model: "ContentType",
    },
    exporter,
  );
}

const csv = (text: string) =>
  Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, "utf8")]);

const FILE = csv(
  "reference,name\r\nalpha,Alpha renamed\r\nbeta,Beta renamed\r\nzeta,Brand new\r\n",
);

let jobId: string;

beforeEach(async () => {
  await resetDatabase();
  addTestExporters([exporter]);

  // Two of the file's three rows match something; the third does not.
  await prisma.contentType.create({
    data: {
      key: "alpha",
      name: "Alpha",
      kind: "COLLECTION",
    },
  });
  await prisma.contentType.create({
    data: {
      key: "beta",
      name: "Beta",
      kind: "COLLECTION",
    },
  });

  const requester = await prisma.user.create({ data: { email: "importer@example.test" } });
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

afterEach(() => removeTestExporters([KEY]));

describe("AC1 — the preview writes NOTHING", () => {
  it("leaves every table in the database byte-for-byte unwritten", async () => {
    const importer = buildImporter();
    const parsed = await parseImportFile(FILE, "csv", importer);

    const before = await snapshotDatabase();
    const summary = await previewImport(importer, parsed, { scope, now: new Date() });
    const after = await snapshotDatabase();

    // Named, so a failure says WHICH table wrote rather than sending the
    // reader through the whole importer.
    expect(snapshotDiff(before, after)).toEqual([]);
    // And the preview did do its work, so the assertion above is not passing
    // because nothing ran.
    expect(summary.counts).toEqual({ create: 1, update: 2, skip: 0, error: 0 });
  });

  it("undoes a definition that DOES write, rather than trusting it not to", async () => {
    // The rollback is the guarantee. This asserts it holds even when the
    // definition's own match rule writes — which is the accident the
    // breakdown names, and the one careful code stops preventing the day
    // somebody adds a helper.
    const importer = buildImporter({ sabotage: true });
    const parsed = await parseImportFile(FILE, "csv", importer);

    const before = await snapshotDatabase();
    await previewImport(importer, parsed, { scope, now: new Date() });
    const after = await snapshotDatabase();

    expect(snapshotDiff(before, after)).toEqual([]);

    // And the write really was attempted: the names are unchanged, so the
    // rollback undid it rather than the update having quietly matched nothing.
    const alpha = await prisma.contentType.findFirstOrThrow({ where: { key: "alpha" } });
    expect(alpha.name).toBe("Alpha");
  });
});

describe("AC2 — counts and a bounded sample of each category", () => {
  it("reports creates, updates and errors with samples in file order", async () => {
    const importer = buildImporter();
    const file = csv("reference,name\r\nalpha,Alpha renamed\r\nbeta,\r\nzeta,New\r\n,Nameless\r\n");
    const parsed = await parseImportFile(file, "csv", importer);
    const summary = await previewImport(importer, parsed, { scope, now: new Date() });

    expect(summary.totalRows).toBe(4);
    expect(summary.counts.update).toBe(2);
    expect(summary.counts.create).toBe(2);
    expect(summary.samples.update.map((row) => row.rowNumber)).toEqual([2, 3]);
    // A matched row names the record it will change, so the operator can look
    // at it before agreeing to anything.
    expect(summary.samples.update[0]!.recordId).toBeTruthy();
  });

  it("bounds the sample without bounding the counts", async () => {
    const importer = buildImporter();
    const rows = Array.from({ length: 25 }, (_, i) => `new-${i},Name ${i}`).join("\r\n");
    const parsed = await parseImportFile(csv(`reference,name\r\n${rows}\r\n`), "csv", importer);
    const summary = await previewImport(importer, parsed, { scope, now: new Date() });

    expect(summary.counts.create).toBe(25);
    // The count is the truth; the sample is what fits on a screen.
    expect(summary.samples.create).toHaveLength(10);
  });
});

describe("🔴 F-079 — a preview is recorded only on a job that has not started", () => {
  it("🔴 refuses to mint a token for a RUNNING, READY or FAILED job, and leaves it as it was", async () => {
    const importer = buildImporter();
    const parsed = await parseImportFile(FILE, "csv", importer);
    const summary = await previewImport(importer, parsed, { scope, now: new Date() });

    for (const status of ["RUNNING", "READY", "FAILED"] as const) {
      await prisma.transferJob.update({
        where: { id: jobId },
        // A FAILED one that had begun to write; one that wrote nothing: imports.test.ts.
        data: { status, previewTokenHash: null, previewExpiresAt: null, historyBatchId: "begun" },
      });

      // The service itself, not the route: the route's own check is a courtesy
      // and this write is what holds against a preview racing an apply.
      await expect(recordPreview(jobId, summary, new Date()), status).rejects.toMatchObject({
        statusCode: 409,
        messageKey: "transfer.import.preview.not_previewable",
      });

      const row = await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } });
      expect(row.status, `${status} is left alone`).toBe(status);
      expect(row.previewTokenHash, `${status} gets no token`).toBeNull();
      expect(row.previewExpiresAt).toBeNull();
    }
  });

  it("still records on a QUEUED job and on a PREVIEWED one (a re-preview)", async () => {
    const importer = buildImporter();
    const parsed = await parseImportFile(FILE, "csv", importer);
    const summary = await previewImport(importer, parsed, { scope, now: new Date() });

    const first = await recordPreview(jobId, summary, new Date());
    const second = await recordPreview(jobId, summary, new Date());
    expect(second.previewToken).not.toBe(first.previewToken);
    const row = await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(row.status).toBe("PREVIEWED");
  });
});

describe("AC3 and AC4 — the confirmation nonce", () => {
  it("accepts the token it minted", async () => {
    const importer = buildImporter();
    const parsed = await parseImportFile(FILE, "csv", importer);
    const summary = await previewImport(importer, parsed, { scope, now: new Date() });
    const { previewToken } = await recordPreview(jobId, summary, new Date());

    const job = await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(checkPreview(job, previewToken, new Date())).toEqual({ ok: true });
  });

  it("stores only the HASH, so a leaked row cannot confirm an import", async () => {
    const importer = buildImporter();
    const parsed = await parseImportFile(FILE, "csv", importer);
    const summary = await previewImport(importer, parsed, { scope, now: new Date() });
    const { previewToken } = await recordPreview(jobId, summary, new Date());

    const job = await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(job.previewTokenHash).toBeTruthy();
    expect(job.previewTokenHash).not.toBe(previewToken);
    // Presenting what the row actually holds is refused, which is the whole
    // point of hashing it.
    expect(checkPreview(job, job.previewTokenHash!, new Date())).toMatchObject({
      key: "transfer.import.preview.token_mismatch",
    });
  });

  it("refuses ANOTHER job's token (AC3)", async () => {
    const importer = buildImporter();
    const parsed = await parseImportFile(FILE, "csv", importer);
    const summary = await previewImport(importer, parsed, { scope, now: new Date() });

    const requester = await prisma.user.findFirstOrThrow();
    const other = await prisma.transferJob.create({
      data: {
        organizationId: ROOT_ORGANIZATION_ID,
        direction: "IMPORT",
        format: "CSV",
        definitionKey: KEY,
        requestedById: requester.id,
      },
    });

    await recordPreview(jobId, summary, new Date());
    const otherPreview = await recordPreview(other.id, summary, new Date());

    // The token names the job, and the job names its own upload — so "the file
    // applied is the file previewed" holds by construction rather than by a
    // separate check somebody could forget.
    const job = await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(checkPreview(job, otherPreview.previewToken, new Date())).toMatchObject({
      key: "transfer.import.preview.token_mismatch",
    });
  });

  it("refuses an expired preview and says so (AC4)", async () => {
    const importer = buildImporter();
    const parsed = await parseImportFile(FILE, "csv", importer);
    const summary = await previewImport(importer, parsed, { scope, now: new Date() });
    const now = new Date();
    const { previewToken } = await recordPreview(jobId, summary, now);

    const job = await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } });
    const later = new Date(now.getTime() + PREVIEW_TTL_MS + 1000);
    expect(checkPreview(job, previewToken, later)).toMatchObject({
      key: "transfer.import.preview.expired",
    });
  });

  it("reports a WRONG token as wrong even when the preview has also expired", async () => {
    // Order matters. Saying "expired" to somebody holding the wrong token
    // tells them their token was right, which is a fact about a secret they
    // do not hold.
    const importer = buildImporter();
    const parsed = await parseImportFile(FILE, "csv", importer);
    const summary = await previewImport(importer, parsed, { scope, now: new Date() });
    const now = new Date();
    await recordPreview(jobId, summary, now);

    const job = await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } });
    const later = new Date(now.getTime() + PREVIEW_TTL_MS + 1000);
    expect(checkPreview(job, "not-the-token", later)).toMatchObject({
      key: "transfer.import.preview.token_mismatch",
    });
  });

  it("refuses a job that was never previewed", async () => {
    const job = await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(checkPreview(job, "anything", new Date())).toMatchObject({
      key: "transfer.import.preview.not_previewed",
    });
  });
});

describe("AC5 — a preview is a snapshot, and says when it was taken", () => {
  it("stores what the operator was SHOWN, and bounds how stale it may be", async () => {
    // The counts are a snapshot of the moment they were computed. They are
    // stored verbatim so the confirmation screen and the audit agree about
    // what was on the screen, and the expiry is what stops a stale one being
    // applied against data that has since moved.
    const importer = buildImporter();
    const parsed = await parseImportFile(FILE, "csv", importer);
    const summary = await previewImport(importer, parsed, { scope, now: new Date() });
    const now = new Date();
    await recordPreview(jobId, summary, now);

    // The world moves: a record the preview reported as a CREATE now exists.
    await prisma.contentType.create({
      data: {
        key: "zeta",
        name: "Zeta",
        kind: "COLLECTION",
      },
    });

    const job = await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } });
    const stored = job.previewSummary as unknown as typeof summary;
    // Unchanged — it is a record of what was shown, not a live query.
    expect(stored.counts).toEqual({ create: 1, update: 2, skip: 0, error: 0 });
    expect(job.previewExpiresAt!.getTime()).toBe(now.getTime() + PREVIEW_TTL_MS);
    expect(job.status).toBe("PREVIEWED");
  });
});
