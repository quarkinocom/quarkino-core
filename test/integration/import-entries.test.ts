import { Readable } from "node:stream";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import { collectStream } from "../helpers/storage.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";
import type { Capability } from "../../src/services/authz/capabilities.js";
import type { Prisma } from "../../src/generated/prisma/client.js";

/**
 * The content-entry importer (M57 T57.4, #372) — the milestone's spine.
 *
 * **The load-bearing case is the preview that changes nothing, asserted on all
 * three tables.** An entry write touches `entries`, `EntryTerm` and
 * `EntryReference`, and the existing sync functions for the latter two read and
 * write through the GLOBAL prisma client — so an importer that called them
 * would leave real join rows behind during a preview that promised to write
 * nothing. The snapshot compares `count(*)` AND `sum(xmin)` per table, because a
 * count cannot tell a row that was written and rolled back from a row that was
 * never written, and cannot see an update at all.
 *
 * **The second thing to read is the refusal surface.** D57.3 says what an entry
 * import may not do — create a content type, invent a term, extend a schema,
 * reach a spec or a price — and each of those is asserted here rather than
 * described in a comment.
 */
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const objects = new Map<string, Buffer>();
const storage = {
  put: async ({ body, key }: { body: Buffer; key?: string }) => {
    objects.set(key ?? "media/0.bin", body);
    return key ?? "media/0.bin";
  },
  putStream: async ({ body, key }: { body: Readable; key: string }) => {
    objects.set(key, await collectStream(body));
    return key;
  },
  getObject: async (key: string) => ({
    body: Readable.from(objects.get(key) ?? Buffer.alloc(0)),
    contentLength: objects.get(key)?.length,
  }),
  delete: async (key: string) => void objects.delete(key),
  publicUrl: (key: string) => `/media/${key}`,
} as unknown as MediaStorage;

vi.mock("../../src/lib/storage/s3-storage.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getMediaStorage: () => storage,
  storageForTarget: () => storage,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { runExport } = await import("../../src/services/export/export.service.js");
const { resolvePermissions } = await import("../../src/services/authz/permission-resolver.js");
const { invalidateUser } = await import("../../src/services/authz/capability-resolver.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { getImporter } = await import("../../src/services/import/registry.js");
const { getExporter } = await import("../../src/services/export/registry.js");
const { parseImportFile } = await import("../../src/services/import/parse-file.js");
const { previewImport } = await import("../../src/services/import/preview.js");
const { applyImport } = await import("../../src/services/import/apply.js");
const { resolveExportScope } = await import("../../src/services/export/gate.js");
const { resolveImportColumns } = await import("../../src/services/import/dynamic-columns.js");
const { enTransfer } = await import("../../src/i18n/messages/en/transfer.js");
const { withImportAttribution } = await import("../../src/services/import/ledger.js");
const { HistoryTargetType } = await import("../../src/services/history/constants.js");

let app: FastifyInstance;
let roleSequence = 0;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  objects.clear();
});

async function operator(capabilities: Capability[]) {
  roleSequence += 1;
  const key = `m57_entry_role_${process.pid}_${roleSequence}`;
  const role = await prisma.role.create({
    data: {
      key,
      name: key,
      level: 50,
      sortOrder: 500,
      capabilities: { create: capabilities.map((capability) => ({ capability })) },
    },
  });
  const user = await prisma.user.create({
    data: {
      email: `${key}@actors.test`,
      role: "ADMIN",
      emailVerifiedAt: new Date(),
      roleAssignments: { create: { roleId: role.id } },
    },
  });
  await invalidateUser(user.id);
  return {
    cookie: `access_token=${app.jwt.sign({ userId: user.id })}`,
    id: user.id,
    actor: {
      id: user.id,
      organizationId: ROOT_ORGANIZATION_ID,
      grants: await resolvePermissions(user.id),
    },
  };
}

const TYPE = "article";

async function contentType(
  typeKey: string,
  fields: { key: string; label: string; type: string; config?: Record<string, unknown> }[] = [],
) {
  const type = await prisma.contentType.create({
    data: { key: typeKey, name: typeKey, kind: "COLLECTION" },
  });
  for (const [index, field] of fields.entries()) {
    const definition = await prisma.contentFieldDefinition.create({
      data: {
        key: `${typeKey}_${field.key}`,
        label: field.label,
        type: field.type as "TEXT",
        ...(field.config ? { config: field.config as Prisma.InputJsonValue } : {}),
      },
    });
    await prisma.contentTypeField.create({
      data: { contentTypeId: type.id, fieldId: definition.id, sortOrder: index },
    });
  }
  return type;
}

async function entry(
  typeId: string,
  slug: string,
  data: Record<string, unknown> = {},
  overrides: Record<string, unknown> = {},
) {
  return prisma.entry.create({
    data: {
      contentTypeId: typeId,
      title: slug,
      slug,
      organizationId: ROOT_ORGANIZATION_ID,
      status: "PUBLISHED",
      data: data as Prisma.InputJsonValue,
      ...overrides,
    },
  });
}

/** The importer as a request sees it — columns resolved for one content type. */
async function resolved(who: Awaited<ReturnType<typeof operator>>, typeKey = TYPE) {
  const importer = getImporter("content.entries")!;
  const exporter = getExporter(importer.exporterKey)!;
  return resolveImportColumns(
    importer,
    { typeKey },
    resolveExportScope(exporter, who.actor),
    who.actor.grants,
  );
}

function contextFor(who: Awaited<ReturnType<typeof operator>>) {
  const exporter = getExporter("content.entries")!;
  return { scope: resolveExportScope(exporter, who.actor), now: new Date() };
}

/**
 * One CSV cell, quoted when it has to be.
 *
 * A naive `join(",")` was the first version and it mis-aligned silently the
 * first time a fixture used a title containing a comma: every cell after it
 * shifted one column right, and the failure surfaced as `"PUBLISHED"` arriving
 * in the `publishedAt` column. A fixture that corrupts its own input produces
 * failures about the code under test.
 */
function cell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** A file carrying every column the resolved importer has, plus the values given. */
async function csvFor(
  who: Awaited<ReturnType<typeof operator>>,
  rows: Record<string, string>[],
  typeKey = TYPE,
) {
  const importer = await resolved(who, typeKey);
  const header = importer.columns.map((column) => cell(column.label));
  const body = rows.map((values) =>
    importer.columns.map((column) => cell(values[column.key] ?? "")).join(","),
  );
  return Buffer.from(`${header.join(",")}\r\n${body.join("\r\n")}\r\n`, "utf8");
}

async function runImport(csv: Buffer, who: Awaited<ReturnType<typeof operator>>, typeKey = TYPE) {
  const importer = await resolved(who, typeKey);
  const context = contextFor(who);
  const parsed = await parseImportFile(csv, "csv", importer);
  const preview = await previewImport(importer, parsed, context);
  const applied = await applyImport(importer, parsed, context);
  return { parsed, preview, applied };
}

async function previewOnly(csv: Buffer, who: Awaited<ReturnType<typeof operator>>) {
  const importer = await resolved(who);
  const parsed = await parseImportFile(csv, "csv", importer);
  return previewImport(importer, parsed, contextFor(who));
}

/**
 * `count(*)` AND `sum(xmin)` for one table.
 *
 * The count alone is the wrong instrument for "nothing was written". It cannot
 * distinguish a row that was inserted and rolled back from one that was never
 * inserted, and it is completely blind to an UPDATE. `xmin` is the inserting
 * transaction id, so its sum moves whenever any row in the table is written or
 * rewritten — which is exactly the question.
 */
async function snapshot(table: string): Promise<string> {
  const rows = await prisma.$queryRawUnsafe<{ n: bigint; x: bigint | null }[]>(
    `SELECT count(*)::bigint AS n, coalesce(sum(xmin::text::bigint), 0)::bigint AS x FROM "${table}"`,
  );
  return `${rows[0]!.n}:${rows[0]!.x}`;
}

async function snapshotAll() {
  return {
    entries: await snapshot("entries"),
    terms: await snapshot("entry_terms"),
    references: await snapshot("entry_references"),
  };
}

describe("AC1 — an unmodified export re-imports to nothing", () => {
  it("reports every row as a skip and changes no row", async () => {
    const who = await operator(["content:manage"]);
    const type = await contentType(TYPE, [{ key: "body", label: "Body", type: "TEXT" }]);
    await entry(type.id, "first", { article_body: "one" });
    await entry(type.id, "second", { article_body: "two" });

    const created = await app.inject({
      method: "POST",
      url: "/admin/exports/",
      headers: { cookie: who.cookie },
      payload: { definitionKey: "content.entries", filters: { typeKey: TYPE } },
    });
    expect(created.statusCode).toBe(202);
    await runExport(created.json().job.id, who.actor);
    const job = await prisma.transferJob.findUniqueOrThrow({
      where: { id: created.json().job.id },
    });
    const file = objects.get(job.objectKey!)!;

    const before = await snapshotAll();
    const { applied } = await runImport(file, who);

    expect(applied.counts).toMatchObject({ created: 0, updated: 0, skipped: 2, failed: 0 });
    // A skip that still rewrote the row would report the same counts, so the
    // tables are asserted rather than the tally.
    expect(await snapshotAll()).toEqual(before);
  });
});

describe("🔒 the preview writes nothing — on all three tables", () => {
  it("leaves entries, terms and references exactly as they were", async () => {
    const who = await operator(["content:manage"]);
    const taxonomy = await prisma.taxonomy.create({
      data: { key: "topics", name: "Topics", contentTypeKeys: [] },
    });
    await prisma.term.create({
      data: { taxonomyId: taxonomy.id, slug: "science", name: "Science" },
    });
    const type = await contentType(TYPE, [
      { key: "body", label: "Body", type: "TEXT" },
      { key: "topic", label: "Topic", type: "TAXONOMY", config: { taxonomyKey: "topics" } },
      { key: "seealso", label: "See also", type: "REFERENCE" },
    ]);
    await entry(type.id, "target", {});
    await entry(type.id, "subject", { article_body: "before" });

    const before = await snapshotAll();

    // A row that would CREATE and a row that would UPDATE, each carrying a term
    // and a reference — so every table this importer touches has work to do.
    const csv = await csvFor(who, [
      {
        typeKey: TYPE,
        slug: "subject",
        locale: "en",
        title: "Subject",
        status: "PUBLISHED",
        "field:article_body": "after",
        "field:article_topic": "science",
        "field:article_seealso": "target",
      },
      {
        typeKey: TYPE,
        slug: "brand-new",
        locale: "en",
        title: "Brand new",
        status: "DRAFT",
        "field:article_body": "fresh",
        "field:article_topic": "science",
        "field:article_seealso": "target",
      },
    ]);

    const summary = await previewOnly(csv, who);
    // The preview must have actually DECIDED something, or "nothing changed" is
    // true of a run that did nothing at all.
    expect(summary.counts).toMatchObject({ create: 1, update: 1, error: 0 });

    expect(await snapshotAll()).toEqual(before);
  });
});

describe("🔒 the preview writes nothing — the UPDATE-only case", () => {
  it("leaves an existing entry's terms untouched, where no foreign key would object", async () => {
    const who = await operator(["content:manage"]);
    const taxonomy = await prisma.taxonomy.create({
      data: { key: "topics", name: "Topics", contentTypeKeys: [] },
    });
    await prisma.term.create({
      data: { taxonomyId: taxonomy.id, slug: "science", name: "Science" },
    });
    const type = await contentType(TYPE, [
      { key: "topic", label: "Topic", type: "TAXONOMY", config: { taxonomyKey: "topics" } },
    ]);
    await entry(type.id, "subject", {});

    const before = await snapshotAll();

    // Deliberately NO create row. The case above has one, and a write that
    // escapes the transaction there hits a foreign key — the entry it points at
    // is uncommitted, so the DATABASE catches the leak and the snapshot never
    // gets to. Here the entry is already committed, so nothing but the snapshot
    // can see a leaked term assignment. That is what makes this the case that
    // proves the instrument rather than the one that proves the behaviour.
    const csv = await csvFor(who, [
      {
        typeKey: TYPE,
        slug: "subject",
        locale: "en",
        title: "Subject",
        status: "DRAFT",
        "field:article_topic": "science",
      },
    ]);

    const summary = await previewOnly(csv, who);
    expect(summary.counts).toMatchObject({ update: 1, error: 0 });
    expect(await snapshotAll()).toEqual(before);
  });
});

describe("🔒 D57.3 — the refusals, asserted rather than described", () => {
  it("never creates a content type", async () => {
    const who = await operator(["content:manage"]);
    await contentType(TYPE, [{ key: "body", label: "Body", type: "TEXT" }]);
    const before = await prisma.contentType.count();

    const csv = await csvFor(who, [
      { typeKey: "no-such-type", slug: "x", locale: "en", title: "X", status: "DRAFT" },
    ]);
    const { applied } = await runImport(csv, who);

    expect(await prisma.contentType.count()).toBe(before);
    expect(applied.failures[0]?.errors[0]).toMatchObject({
      column: "typeKey",
      key: "transfer.import.entry.unknown_type",
      value: "no-such-type",
    });
    expect(enTransfer["transfer.import.entry.unknown_type"]).toBeTruthy();
  });

  it("never invents a term, and names the slug that did not resolve", async () => {
    const who = await operator(["content:manage"]);
    const taxonomy = await prisma.taxonomy.create({
      data: { key: "topics", name: "Topics", contentTypeKeys: [] },
    });
    await prisma.term.create({
      data: { taxonomyId: taxonomy.id, slug: "science", name: "Science" },
    });
    const type = await contentType(TYPE, [
      { key: "topic", label: "Topic", type: "TAXONOMY", config: { taxonomyKey: "topics" } },
    ]);
    await entry(type.id, "subject", {});
    const before = await prisma.term.count();

    const csv = await csvFor(who, [
      {
        typeKey: TYPE,
        slug: "subject",
        locale: "en",
        title: "Subject",
        status: "DRAFT",
        "field:article_topic": "science; astrology",
      },
    ]);
    const { applied } = await runImport(csv, who);

    expect(await prisma.term.count()).toBe(before);
    expect(applied.failures[0]?.errors[0]).toMatchObject({
      column: "field:article_topic",
      key: "transfer.import.entry.unknown_term",
      // NAMED, not counted. An operator correcting a hundred-row file needs to
      // know which of the two slugs was wrong.
      value: "astrology",
    });
  });

  it("never extends a type's schema through a column name", async () => {
    const who = await operator(["content:manage"]);
    const type = await contentType(TYPE, [{ key: "body", label: "Body", type: "TEXT" }]);
    await entry(type.id, "subject", { article_body: "kept" });

    const importer = await resolved(who);
    const header = [...importer.columns.map((c) => c.label), "Invented"];
    const row = importer.columns.map(
      (c) =>
        ({ typeKey: TYPE, slug: "subject", locale: "en", title: "Subject", status: "DRAFT" })[
          c.key as string
        ] ?? "",
    );
    const csv = Buffer.from(`${header.join(",")}\r\n${row.join(",")},smuggled\r\n`, "utf8");

    const parsed = await parseImportFile(csv, "csv", importer);
    expect(parsed.extraColumns).toEqual(["Invented"]);

    await applyImport(importer, parsed, contextFor(who));
    const stored = await prisma.entry.findFirstOrThrow({ where: { slug: "subject" } });
    expect(stored.data).toEqual({ article_body: "kept" });
  });

  it("has no column for a spec, a price or a block at all", async () => {
    const who = await operator(["content:manage"]);
    await contentType(TYPE, [{ key: "body", label: "Body", type: "TEXT" }]);
    const importer = await resolved(who);
    const keys = importer.columns.map((column) => column.key);

    // Refusal by ABSENCE, which is the strongest kind available: there is
    // nothing to guard because there is nothing to accept. Asserted as the full
    // column set so adding one later fails here deliberately.
    expect(keys).toEqual([
      "typeKey",
      "slug",
      "locale",
      "title",
      "status",
      "publishedAt",
      "sortOrder",
      "parentSlug",
      "urlEncode",
      "field:article_body",
    ]);
  });
});

describe("🔒 AC6 — an entry in another organisation is refused, never forked", () => {
  it("reports out_of_scope and creates no second entry", async () => {
    const who = await operator(["content:manage"]);
    const other = await prisma.organization.create({
      data: { key: `m57_entry_other_${process.pid}`, name: "Other" },
    });
    const type = await contentType(TYPE, [{ key: "body", label: "Body", type: "TEXT" }]);
    await entry(type.id, "theirs", { article_body: "theirs" }, { organizationId: other.id });

    const csv = await csvFor(who, [
      {
        typeKey: TYPE,
        slug: "theirs",
        locale: "en",
        title: "Ours now",
        status: "DRAFT",
        "field:article_body": "changed",
      },
    ]);
    const { applied } = await runImport(csv, who);

    // The DAMAGE before the tally: exactly one entry with that slug, still the
    // other organisation's, still saying what it said.
    const rows = await prisma.entry.findMany({ where: { slug: "theirs" } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.organizationId).toBe(other.id);
    expect(rows[0]!.data).toEqual({ article_body: "theirs" });
    expect(applied.counts.failed).toBe(1);
  });
});

describe("what it writes, when it is allowed to", () => {
  it("creates an entry with a derived url key and its own translation group", async () => {
    const who = await operator(["content:manage"]);
    await contentType(TYPE, [{ key: "body", label: "Body", type: "TEXT" }]);

    const csv = await csvFor(who, [
      {
        typeKey: TYPE,
        slug: "new-piece",
        locale: "en",
        title: "A New Piece",
        status: "DRAFT",
        "field:article_body": "hello",
        // Deliberately supplied and deliberately ignored: `urlEncode` is
        // read-only, so a file cannot collide two entries' public keys.
        urlEncode: "hijacked",
      },
    ]);
    const { applied } = await runImport(csv, who);
    expect(applied.counts).toMatchObject({ created: 1, failed: 0 });

    const created = await prisma.entry.findFirstOrThrow({ where: { slug: "new-piece" } });
    // Derived by `buildUrlKey` from the TITLE, not carried in from the file.
    expect(created.urlEncode).toBe("A-New-Piece");
    expect(created.urlEncode).not.toBe("hijacked");
    expect(created.data).toEqual({ article_body: "hello" });
    expect(created.translationGroupId).toBeTruthy();
  });

  it("🔴 F-077 — a file cannot publish an entry, unpublish one or set its date", async () => {
    const who = await operator(["content:manage"]);
    const type = await contentType(TYPE, [{ key: "body", label: "Body", type: "TEXT" }]);
    await entry(type.id, "draft-piece", { article_body: "x" }, { status: "DRAFT" });
    const live = await entry(
      type.id,
      "live-piece",
      { article_body: "x" },
      { status: "PUBLISHED", publishedAt: new Date("2020-01-01T00:00:00.000Z") },
    );

    const csv = await csvFor(who, [
      {
        typeKey: TYPE,
        slug: "draft-piece",
        locale: "en",
        title: "A new title",
        status: "PUBLISHED",
        publishedAt: "2031-05-05",
        "field:article_body": "x",
      },
      {
        typeKey: TYPE,
        slug: "live-piece",
        locale: "en",
        title: "live-piece",
        status: "DRAFT",
        publishedAt: "2031-05-05",
        "field:article_body": "x",
      },
      {
        typeKey: TYPE,
        slug: "fresh-piece",
        locale: "en",
        title: "Fresh",
        status: "PUBLISHED",
        publishedAt: "2031-05-05",
        "field:article_body": "y",
      },
    ]);
    const { applied } = await runImport(csv, who);
    expect(applied.counts, JSON.stringify(applied.failures)).toMatchObject({
      created: 1,
      updated: 1,
      failed: 0,
    });

    // The other columns still apply (the title changed) and the state did not.
    const draft = await prisma.entry.findFirstOrThrow({ where: { slug: "draft-piece" } });
    expect(draft.title).toBe("A new title");
    expect(draft.status, "a file does not publish").toBe("DRAFT");
    expect(draft.publishedAt).toBeNull();

    const stillLive = await prisma.entry.findFirstOrThrow({ where: { id: live.id } });
    expect(stillLive.status, "a file does not unpublish").toBe("PUBLISHED");
    expect(stillLive.publishedAt?.toISOString()).toBe("2020-01-01T00:00:00.000Z");

    const created = await prisma.entry.findFirstOrThrow({ where: { slug: "fresh-piece" } });
    expect(created.status, "a created entry is a draft whatever the file says").toBe("DRAFT");
    expect(created.publishedAt).toBeNull();
  });

  it("🔴 F-077 — the importer declares status and publishedAt read-only", async () => {
    const who = await operator(["content:manage"]);
    await contentType(TYPE, [{ key: "body", label: "Body", type: "TEXT" }]);
    const importer = await resolved(who);
    const readOnly = importer.columns.filter((column) => column.readOnly).map((c) => c.key);
    expect(readOnly).toEqual(expect.arrayContaining(["status", "publishedAt"]));
  });

  it("leaves a TEMPLATE alone when the file says PUBLISHED, and the row does not fail", async () => {
    const who = await operator(["content:manage"]);
    const type = await contentType(TYPE, [{ key: "body", label: "Body", type: "TEXT" }]);
    await entry(type.id, "starter", { article_body: "x" }, { status: "DRAFT", isTemplate: true });

    // The row used to be refused by `entries_template_never_published`; with
    // the state read-only there is nothing to refuse and nothing to write.
    const csv = await csvFor(who, [
      {
        typeKey: TYPE,
        slug: "starter",
        locale: "en",
        title: "starter",
        status: "PUBLISHED",
        "field:article_body": "x",
      },
    ]);
    const { applied } = await runImport(csv, who);
    expect(applied.counts).toMatchObject({ updated: 0, failed: 0 });
    const stored = await prisma.entry.findFirstOrThrow({ where: { slug: "starter" } });
    expect(stored.status).toBe("DRAFT");
    expect(stored.isTemplate).toBe(true);
  });

  it("survives one unwritable row and still describes the other nine (#1090)", async () => {
    const who = await operator(["content:manage"]);
    await contentType(TYPE, [{ key: "body", label: "Body", type: "TEXT" }]);

    /*
     * File row 4 is the unwritable one — its sort order is out of range for the
     * column, which the database refuses (it used to publish a TEMPLATE, until
     * the status became read-only, F-077) — and rows 5-11 sit after it deliberately. Row numbers
     * are the FILE's, so the header is row 1 and the first data row is row 2.
     *
     * 🔴 They are the assertion. A plain `try/catch` would pass rows 1-3 and
     * report SEVEN failures, because a PostgreSQL error aborts the transaction
     * and every later statement fails with `25P02`. That reads as an answer
     * rather than a crash, which is worse than what it replaced. The measured
     * fix is a savepoint per row (`row-savepoint.ts`).
     */
    const rows = Array.from({ length: 10 }, (_, index) => ({
      typeKey: TYPE,
      slug: `row-${index + 1}`,
      locale: "en",
      title: `row ${index + 1}`,
      ...(index === 2 ? { sortOrder: "99999999999" } : {}),
      "field:article_body": "x",
    }));
    const csv = await csvFor(who, rows);

    const before = await snapshotAll();
    const preview = await previewOnly(csv, who);
    const after = await snapshotAll();

    // AC1 — nine described, and the tenth named by its row number.
    expect(preview.counts).toEqual({ create: 9, update: 0, skip: 0, error: 1 });
    expect(preview.samples.create.map((one) => one.rowNumber)).toEqual([
      2, 3, 5, 6, 7, 8, 9, 10, 11,
    ]);
    expect(preview.samples.error).toEqual([
      {
        rowNumber: 4,
        action: "error",
        errors: [{ column: "", key: "transfer.import.row.write_failed", value: "4" }],
      },
    ]);

    // AC2 — the rollback is untouched by the savepoints inside it.
    expect(after).toEqual(before);

    /*
     * AC5, and the reason the preview is worth having: the same file through
     * the phase that writes. The counts agree name for name, and AC3's shape
     * holds because both phases build the failure with the same function —
     * asserted by comparing them rather than by reading the code.
     */
    const importer = await resolved(who);
    const parsed = await parseImportFile(csv, "csv", importer);
    const applied = await applyImport(importer, parsed, contextFor(who), { mode: "best_effort" });

    expect(applied.counts).toEqual({ created: 9, updated: 0, skipped: 0, failed: 1 });
    expect(applied.failures).toEqual([{ rowNumber: 4, errors: preview.samples.error[0]?.errors }]);
    expect(await prisma.entry.count({ where: { slug: { startsWith: "row-" } } })).toBe(9);
  });

  it("tells a schema refusal from a service refusal, in both phases (#1090)", async () => {
    const who = await operator(["content:manage"]);
    await contentType(TYPE, [{ key: "body", label: "Body", type: "TEXT" }]);

    /*
     * AC4. The two failures a row can suffer are not the same failure, and the
     * difference is not cosmetic: a schema refusal ABORTS the transaction and a
     * service refusal leaves it usable. Classifying by the error's class cannot
     * see it — a duplicate key and a `findFirstOrThrow` that matched nothing are
     * both `PrismaClientKnownRequestError` — so the engine asks the database.
     *
     * File row 3 throws out of the definition's own `apply`, which is what a
     * rule the importer could not anticipate looks like. Row 4 carries a sort
     * order the column cannot hold and is refused by the database. Rows 2 and 5 prove
     * neither poisoned the rest.
     */
    const real = await resolved(who);
    const importer = {
      ...real,
      apply: async (...args: Parameters<typeof real.apply>) => {
        if (String(args[0].slug) === "boom") throw new Error("refused by a rule");
        return real.apply(...args);
      },
    };

    const csv = await csvFor(
      who,
      ["ok-1", "boom", "overflow", "ok-4"].map((slug, index) => ({
        typeKey: TYPE,
        slug,
        locale: "en",
        title: `row ${index + 1}`,
        ...(slug === "overflow" ? { sortOrder: "99999999999" } : {}),
        "field:article_body": "x",
      })),
    );
    const parsed = await parseImportFile(csv, "csv", importer);

    const preview = await previewImport(importer, parsed, contextFor(who));
    expect(preview.counts).toEqual({ create: 2, update: 0, skip: 0, error: 2 });
    expect(preview.samples.error).toEqual([
      {
        rowNumber: 3,
        action: "error",
        errors: [{ column: "", key: "transfer.import.row.service_failed", value: "3" }],
      },
      {
        rowNumber: 4,
        action: "error",
        errors: [{ column: "", key: "transfer.import.row.write_failed", value: "4" }],
      },
    ]);

    // The apply says the same two things, so the panel never shows one row two
    // vocabularies depending on which phase produced it.
    const applied = await applyImport(importer, parsed, contextFor(who), { mode: "best_effort" });
    expect(applied.counts).toEqual({ created: 2, updated: 0, skipped: 0, failed: 2 });
    expect(applied.failures.flatMap((one) => one.errors.map((e) => e.key))).toEqual([
      "transfer.import.row.service_failed",
      "transfer.import.row.write_failed",
    ]);
  });

  it("stores terms and references as ids, and mirrors them into the join tables", async () => {
    const who = await operator(["content:manage"]);
    const taxonomy = await prisma.taxonomy.create({
      data: { key: "topics", name: "Topics", contentTypeKeys: [] },
    });
    const term = await prisma.term.create({
      data: { taxonomyId: taxonomy.id, slug: "science", name: "Science" },
    });
    const type = await contentType(TYPE, [
      { key: "topic", label: "Topic", type: "TAXONOMY", config: { taxonomyKey: "topics" } },
      { key: "seealso", label: "See also", type: "REFERENCE" },
    ]);
    const target = await entry(type.id, "target", {});
    await entry(type.id, "subject", {});

    const csv = await csvFor(who, [
      {
        typeKey: TYPE,
        slug: "subject",
        locale: "en",
        title: "Subject",
        status: "DRAFT",
        "field:article_topic": "science",
        "field:article_seealso": "target",
      },
    ]);
    const { applied } = await runImport(csv, who);
    expect(applied.counts).toMatchObject({ updated: 1, failed: 0 });

    const stored = await prisma.entry.findFirstOrThrow({ where: { slug: "subject" } });
    // The file carries SLUGS because a human reads and edits them; `data` holds
    // ids because that is what every other reader of an entry expects.
    expect(stored.data).toEqual({ article_topic: [term.id], article_seealso: target.id });

    // The exporter reads taxonomy from the JOIN table, not from `data`, so an
    // import that wrote only `data` would produce an entry whose next export
    // shows no terms at all.
    const assignments = await prisma.entryTerm.findMany({ where: { entryId: stored.id } });
    expect(assignments.map((row) => row.termId)).toEqual([term.id]);
    const edges = await prisma.entryReference.findMany({ where: { fromEntryId: stored.id } });
    expect(edges.map((row) => row.toEntryId)).toEqual([target.id]);
  });

  it("refuses a reference to a slug this operator cannot see", async () => {
    const who = await operator(["content:manage"]);
    const other = await prisma.organization.create({
      data: { key: `m57_entry_ref_${process.pid}`, name: "Other" },
    });
    const type = await contentType(TYPE, [
      { key: "seealso", label: "See also", type: "REFERENCE" },
    ]);
    await entry(type.id, "hidden", {}, { organizationId: other.id });
    await entry(type.id, "subject", {});

    const csv = await csvFor(who, [
      {
        typeKey: TYPE,
        slug: "subject",
        locale: "en",
        title: "Subject",
        status: "DRAFT",
        "field:article_seealso": "hidden",
      },
    ]);
    const { applied } = await runImport(csv, who);

    // Without the narrowing on that lookup a file could point one
    // organisation's entry at another's by naming its slug — a reference that
    // reads as ordinary in the admin and leaks a title, a URL and an existence.
    expect(applied.failures[0]?.errors[0]).toMatchObject({
      column: "field:article_seealso",
      key: "transfer.import.entry.unknown_reference",
      value: "hidden",
    });
  });
});

describe("the engine records the change, not the definition", () => {
  it("writes a change record carrying the run's batch id", async () => {
    const who = await operator(["content:manage"]);
    const type = await contentType(TYPE, [{ key: "body", label: "Body", type: "TEXT" }]);
    await entry(type.id, "tracked", { article_body: "before" }, { status: "DRAFT" });

    const csv = await csvFor(who, [
      {
        typeKey: TYPE,
        slug: "tracked",
        locale: "en",
        // A TRACKED column has to move, or the assertion proves nothing about
        // the engine. `Entry.data` is deliberately absent from
        // `history/registry.ts` — `EntryVersion` already snapshots the whole
        // entry for rollback, and this table answers the different question of
        // which FIELD changed. So the row changes `title`, and the
        // first version of this test, which moved only `data`, correctly
        // recorded nothing.
        title: "Tracked, renamed",
        "field:article_body": "after",
      },
    ]);

    const importer = await resolved(who);
    const parsed = await parseImportFile(csv, "csv", importer);
    const batchId = "m57_entry_batch";
    const applied = await withImportAttribution(who.id, batchId, () =>
      applyImport(importer, parsed, contextFor(who)),
    );
    expect(applied.counts).toMatchObject({ updated: 1, failed: 0 });

    const stored = await prisma.entry.findFirstOrThrow({ where: { slug: "tracked" } });
    // `history-writes.test.ts` exempts this file on the claim that the ENGINE
    // captures for every non-skip row — `apply.ts:288`, `ledger.ts`'s stated
    // design. That is a claim about behaviour, so it is asserted here rather
    // than believed on the strength of its own paragraph.
    const records = await prisma.changeRecord.findMany({
      where: { targetType: HistoryTargetType.Entry, targetId: stored.id },
    });
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ actorId: who.id, batchId });
  });
});

describe("🔒 AC11 — the write permission, not the exporter's read one", () => {
  it("hides the importer from an operator with no power over content", async () => {
    const reader = await operator(["media:manage"]);
    const response = await app.inject({
      method: "GET",
      url: "/admin/imports/",
      headers: { cookie: reader.cookie },
    });
    expect(response.json().importers.map((item: { key: string }) => item.key)).not.toContain(
      "content.entries",
    );
  });
});

describe("#1130 — a price the editor would refuse is refused by the import, on its column", () => {
  // The editor refuses a price that is not whole, non-negative cents on any
  // entry carrying the key (M29). This importer validated field types only, so
  // a decimal passed the NUMBER field and the row reached the price indexes,
  // whose `::int` cast then aborted the write — an import failure naming no
  // column. It applies the editor's rule now, in the editor's words.
  async function typeWith(
    typeKey: string,
    fields: { key: string; type: string; config?: object }[],
  ) {
    const type = await prisma.contentType.create({
      data: { key: typeKey, name: typeKey, kind: "COLLECTION" },
    });
    for (const [index, field] of fields.entries()) {
      const definition = await prisma.contentFieldDefinition.upsert({
        where: { key: field.key },
        update: {},
        create: {
          key: field.key,
          label: field.key,
          type: field.type as "TEXT",
          ...(field.config ? { config: field.config as Prisma.InputJsonValue } : {}),
        },
      });
      await prisma.contentTypeField.create({
        data: { contentTypeId: type.id, fieldId: definition.id, sortOrder: index },
      });
    }
    return type;
  }
  const row = (typeKey: string, slug: string, fields: Record<string, string>) => ({
    typeKey,
    slug,
    locale: "en",
    title: slug,
    status: "DRAFT",
    ...Object.fromEntries(Object.entries(fields).map(([k, v]) => [`field:${k}`, v])),
  });

  it("names the column of a product price that is not whole cents, or past nine digits", async () => {
    const who = await operator(["content:manage"]);
    const PRICE = { integer: true, max: 999_999_999 };
    await typeWith("product", [
      { key: "price_cents", type: "NUMBER", config: PRICE },
      { key: "compare_at_cents", type: "NUMBER", config: PRICE },
    ]);
    // One file per row: the default mode is all-or-nothing, and the first
    // refusal would abort the others before they were judged.
    const imported = async (fields: Record<string, string>, slug: string) =>
      (
        await runImport(
          await csvFor(who, [row("product", slug, fields)], "product"),
          who,
          "product",
        )
      ).applied;
    const refusals = [];
    for (const [slug, fields] of [
      ["decimal", { price_cents: "1250.5" }],
      ["too-many", { price_cents: "1000000000" }],
      ["below", { price_cents: "5000", compare_at_cents: "4000" }],
    ] as const) {
      const applied = await imported(fields, slug);
      expect(applied.counts, slug).toMatchObject({ created: 0, failed: 1 });
      refusals.push(...applied.failures.flatMap((f) => f.errors.map((e) => [e.column, e.key])));
    }
    // The field's own errors arrive worded, as the editor words them; the price
    // rule's arrive as keys, which the failure report resolves in the reader's
    // locale (`renderRowReason`).
    expect(refusals).toEqual([
      ["field:price_cents", "Must be a whole number."],
      ["field:price_cents", "Must be at most 999999999."],
      ["field:compare_at_cents", "price.compare_at_below_price"],
    ]);

    const whole = await imported({ price_cents: "125000", compare_at_cents: "150000" }, "whole");
    expect(whole.counts).toMatchObject({ created: 1, failed: 0 });
    expect((await prisma.entry.findMany({ select: { slug: true } })).map((e) => e.slug)).toEqual([
      "whole",
    ]);
  });

  it("refuses a text price on any type exactly as the editor does", async () => {
    const who = await operator(["content:manage"]);
    await typeWith("service", [{ key: "price_cents", type: "TEXT" }]);
    const csv = await csvFor(
      who,
      [row("service", "fitting", { price_cents: "on request" })],
      "service",
    );
    const { applied } = await runImport(csv, who, "service");

    expect(applied.counts).toMatchObject({ created: 0, failed: 1 });
    expect(applied.failures[0]?.errors).toEqual([
      expect.objectContaining({ column: "field:price_cents", key: "price.not_a_number" }),
    ]);
  });

  it("🔴 refuses a tax class that is not there or is retired, unless the entry has it (#356)", async () => {
    const who = await operator(["content:manage"]);
    await typeWith("product", [{ key: "tax_class", type: "TEXT" }]);
    await prisma.taxClass.createMany({
      data: [
        { key: "books", name: "Books", kind: "STANDARD" },
        { key: "old", name: "Old", kind: "STANDARD", isActive: false },
      ],
    });
    const imported = async (slug: string, taxClass: string) =>
      (
        await runImport(
          await csvFor(who, [row("product", slug, { tax_class: taxClass })], "product"),
          who,
          "product",
        )
      ).applied;
    for (const [taxClass, key] of [
      ["nothing", "tax.class_not_found"],
      ["old", "tax.class_inactive"],
    ] as const) {
      const applied = await imported(`with-${taxClass}`, taxClass);
      expect(applied.counts, taxClass).toMatchObject({ created: 0, failed: 1 });
      expect(applied.failures[0]?.errors).toEqual([
        { column: "field:tax_class", key, value: taxClass },
      ]);
    }
    expect((await imported("novel", "books")).counts).toMatchObject({ created: 1, failed: 0 });
    await prisma.taxClass.update({ where: { key: "books" }, data: { isActive: false } });
    expect((await imported("novel", "books")).counts).toMatchObject({ failed: 0 });
  });
});
