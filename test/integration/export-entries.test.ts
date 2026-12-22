import { Readable } from "node:stream";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import { collectStream } from "../helpers/storage.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";
import type { Prisma } from "../../src/generated/prisma/client.js";
import type { Capability } from "../../src/services/authz/capabilities.js";

/**
 * The content-entry export (M57 T57.3, #372).
 *
 * **The case that decides the design is AC1**: no `typeKey`, no export. Every
 * other assertion here is about a file whose column set is knowable, and it is
 * only knowable because of that refusal.
 *
 * **The case that will catch a real leak is AC6**, and it asserts row IDENTITY
 * rather than a count: an organisation predicate dropped from the `where`
 * produces more rows, and so does a pagination bug. Only the identity of the
 * rows separates them.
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
const { getExporter } = await import("../../src/services/export/registry.js");
const { resolveExportScope, availableColumns } = await import("../../src/services/export/gate.js");
const { columnIsPersonal } = await import("../../src/services/export/personal-columns.js");
const { enTransfer } = await import("../../src/i18n/messages/en/transfer.js");
const { UNEXPORTABLE_FIELD_TYPES, FIELD_PREFIX, LIST_SEPARATOR } =
  await import("../../src/services/export/definitions/entries.export.js");

let app: FastifyInstance;
let sequence = 0;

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
  sequence += 1;
  const key = `m57_entry_role_${process.pid}_${sequence}`;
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

/** A content type with the given fields assigned, in order. */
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

/** Run the export through the real endpoint and hand back the bytes. */
async function exportEntries(
  who: Awaited<ReturnType<typeof operator>>,
  filters: Record<string, string>,
) {
  const created = await app.inject({
    method: "POST",
    url: "/admin/exports/",
    headers: { cookie: who.cookie },
    payload: { definitionKey: "content.entries", filters },
  });
  if (created.statusCode !== 202) return { status: created.statusCode, body: created.json() };
  await runExport(created.json().job.id, who.actor);
  const job = await prisma.transferJob.findUniqueOrThrow({ where: { id: created.json().job.id } });
  return {
    status: 202,
    job,
    text: (objects.get(job.objectKey ?? "") ?? Buffer.alloc(0)).toString("utf8"),
  };
}

function rowsOf(text: string): string[] {
  return text
    .replace(/^\ufeff/, "")
    .split("\r\n")
    .filter((line) => line.length > 0);
}

describe("D57.4 / AC1-AC2 — a typeKey is required, and it must exist", () => {
  it("refuses a request with no type rather than serving the union of every type's fields", async () => {
    const who = await operator(["content:manage"]);
    const type = await contentType("m57_widget");
    await entry(type.id, "widget-one");

    const result = await exportEntries(who, {});
    // Refused at the REQUEST, before a job row exists — the engine resolves the
    // dynamic column set while creating the job, so the definition's refusal
    // lands there. Better than the run-time failure this test first expected:
    // an operator gets a 400 they can act on rather than a job that goes
    // FAILED thirty seconds later.
    expect(result.status).toBe(400);
    // Asserted against the CATALOGUE rather than against a copy of the
    // sentence, so the test cannot pass while the caller reads an English
    // fallback for a key no catalogue carries — the bytes an operator sees,
    // resolved from the key this code actually threw.
    expect(result.body.error.message).toBe(enTransfer["transfer.export.entries.type_required"]);
    // ...and NO job was created, so a refused export leaves no row behind.
    expect(await prisma.transferJob.count({ where: { definitionKey: "content.entries" } })).toBe(0);
  });

  it("refuses a type the instance does not have, and says which", async () => {
    const who = await operator(["content:manage"]);
    const result = await exportEntries(who, { typeKey: "m57_nonexistent" });

    expect(result.status).toBe(400);
    // WHICH refusal, not merely that one happened: a missing type and an
    // unknown one are two rules that reject the same request, and a boolean
    // "it was refused" cannot tell them apart.
    expect(result.body.error.message).toBe(
      enTransfer["transfer.export.entries.unknown_type"]!.replace("{typeKey}", "m57_nonexistent"),
    );
    expect(result.body.error.message).not.toBe(enTransfer["transfer.export.entries.type_required"]);
    expect(await prisma.transferJob.count({ where: { definitionKey: "content.entries" } })).toBe(0);
  });
});

describe("AC3-AC4 — the type's own fields, in its own order, after the static ones", () => {
  it("carries exactly the declared fields and nothing else", async () => {
    const who = await operator(["content:manage"]);
    const type = await contentType("m57_article", [
      { key: "headline", label: "Headline", type: "TEXT" },
      { key: "wordcount", label: "Word count", type: "NUMBER" },
      { key: "featured", label: "Featured", type: "BOOLEAN" },
    ]);
    await entry(type.id, "article-one", {
      m57_article_headline: "A headline",
      m57_article_wordcount: 420,
      m57_article_featured: true,
    });

    const result = await exportEntries(who, { typeKey: "m57_article" });
    const [header, first] = rowsOf(result.text!);

    // The static columns lead, always, so two types' files read as one file
    // with a different tail.
    expect(header).toBe(
      "Content type,Slug,Locale,Title,Status,Published at,Sort order,Parent slug,URL key," +
        "Headline,Word count,Featured",
    );
    expect(first).toContain("A headline");
    expect(first).toContain("420");
  });

  it("appends a field added between two exports without moving the leading columns", async () => {
    const who = await operator(["content:manage"]);
    const type = await contentType("m57_article", [
      { key: "headline", label: "Headline", type: "TEXT" },
    ]);
    await entry(type.id, "article-one", { m57_article_headline: "First" });

    const before = rowsOf((await exportEntries(who, { typeKey: "m57_article" })).text!)[0]!;

    const extra = await prisma.contentFieldDefinition.create({
      data: { key: "m57_article_subtitle", label: "Subtitle", type: "TEXT" },
    });
    await prisma.contentTypeField.create({
      data: { contentTypeId: type.id, fieldId: extra.id, sortOrder: 1 },
    });

    objects.clear();
    const after = rowsOf((await exportEntries(who, { typeKey: "m57_article" })).text!)[0]!;
    expect(after).toBe(`${before},Subtitle`);
  });
});

describe("D57.14 — the field types a spreadsheet cannot carry are ABSENT, not flattened", () => {
  it("omits every unexportable type and keeps every other one", async () => {
    const who = await operator(["content:manage"]);
    const type = await contentType("m57_mixed", [
      { key: "headline", label: "Headline", type: "TEXT" },
      { key: "photos", label: "Photos", type: "GALLERY" },
      { key: "cover", label: "Cover", type: "IMAGE" },
      { key: "clip", label: "Clip", type: "VIDEO" },
      { key: "faqs", label: "FAQs", type: "GROUP" },
      { key: "record", label: "Record", type: "ALBUM" },
      { key: "tone", label: "Tone", type: "SELECT" },
    ]);
    await entry(type.id, "mixed-one", {});

    const header = rowsOf((await exportEntries(who, { typeKey: "m57_mixed" })).text!)[0]!;

    // Both directions. The absence is the decision, so it is asserted; and the
    // presence of the two that ARE carryable stops the refusal quietly widening.
    for (const label of ["Photos", "Cover", "Clip", "FAQs", "Record"]) {
      expect(header, `${label} must be absent`).not.toContain(label);
    }
    expect(header).toContain("Headline");
    expect(header).toContain("Tone");

    // And the omission list itself is pinned, so removing a type from it is a
    // deliberate act rather than a quiet widening of what leaves the building.
    expect(Object.keys(UNEXPORTABLE_FIELD_TYPES).sort()).toEqual([
      "ALBUM",
      "GALLERY",
      "GROUP",
      "IMAGE",
      "VIDEO",
    ]);
  });
});

describe("AC7 — terms, references and multi-selects are flattened to what survives a migration", () => {
  it("writes term SLUGS, a referenced entry's SLUG, and joined multi-select values", async () => {
    const who = await operator(["content:manage"]);
    const taxonomy = await prisma.taxonomy.create({
      data: { key: "m57_topics", name: "Topics" },
    });
    const [one, two] = await Promise.all([
      prisma.term.create({ data: { taxonomyId: taxonomy.id, name: "Design", slug: "design" } }),
      prisma.term.create({ data: { taxonomyId: taxonomy.id, name: "Travel", slug: "travel" } }),
    ]);

    const type = await contentType("m57_post", [
      { key: "topics", label: "Topics", type: "TAXONOMY", config: { taxonomyKey: "m57_topics" } },
      { key: "related", label: "Related", type: "REFERENCE" },
      { key: "tags", label: "Tags", type: "MULTISELECT" },
    ]);
    const target = await entry(type.id, "target-post");
    const subject = await entry(type.id, "subject-post", {
      m57_post_related: target.id,
      m57_post_tags: ["alpha", "beta"],
    });
    await prisma.entryTerm.createMany({
      data: [
        { entryId: subject.id, termId: one.id },
        { entryId: subject.id, termId: two.id },
      ],
    });

    const lines = rowsOf((await exportEntries(who, { typeKey: "m57_post" })).text!);
    const row = lines.find((line) => line.startsWith("m57_post,subject-post"))!;

    // Slugs, not ids: a slug is what an operator recognises and what means the
    // same thing in the instance a migration is heading for.
    expect(row).toContain(`design${LIST_SEPARATOR}travel`);
    expect(row).toContain("target-post");
    expect(row).toContain(`alpha${LIST_SEPARATOR}beta`);
    expect(row).not.toContain(target.id);
    expect(row).not.toContain(one.id);
  });
});

describe("🔒 AC6 — an operator sees no other organisation's entries", () => {
  it("is asserted by row identity, not by a count", async () => {
    const who = await operator(["content:manage"]);
    const other = await prisma.organization.create({
      data: { key: `m57-other-${process.pid}`, name: "Other" },
    });
    const type = await contentType("m57_scoped", []);
    await entry(type.id, "ours");
    await entry(type.id, "theirs", {}, { organizationId: other.id });

    const lines = rowsOf((await exportEntries(who, { typeKey: "m57_scoped" })).text!);
    const slugs = lines.slice(1).map((line) => line.split(",")[1]);

    // Identity, because a dropped organisation predicate and a pagination bug
    // both change the COUNT and only one of them puts "theirs" in the file.
    expect(slugs).toEqual(["ours"]);
    expect(slugs).not.toContain("theirs");
  });
});

describe("🔒 AC10 — no personal column, and it is asserted rather than assumed", () => {
  it("declares no personalColumnPermission and carries no column personal-data flags", async () => {
    const who = await operator(["content:manage"]);
    const definition = getExporter("content.entries")!;
    await contentType("m57_plain", [{ key: "headline", label: "Headline", type: "TEXT" }]);

    expect(definition.personalColumnPermission).toBeUndefined();

    const scope = resolveExportScope(definition, who.actor);
    const columns = await availableColumns(definition, { typeKey: "m57_plain" }, scope);
    const personal = columns.filter((column) => columnIsPersonal(column)).map((c) => c.key);
    // The current answer, pinned. `Entry` IS classified `holds: "personal"` —
    // its one personal column is `duplicatedByUserId` — so a later column that
    // names it, or `authorId`, fails here and has to arrive with the
    // permission `defineExporter` would then demand.
    expect(personal).toEqual([]);
    // The dynamic columns went through the same gate as the static ones.
    expect(columns.some((column) => column.key === `${FIELD_PREFIX}m57_plain_headline`)).toBe(true);
  });
});
