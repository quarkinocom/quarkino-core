import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Blocks (issue #14: F-181).
 *
 * F-181 is proved by what the stored block still holds after a restricted editor
 * saved it;
 */
vi.mock("../../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks } = await import("../../helpers/queue-mocks.js");
  return makeQueueMocks();
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability } = await import("../../helpers/actors.js");

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => resetDatabase());

const unique = () => Math.random().toString(36).slice(2, 10);

async function pageType() {
  return prisma.contentType.create({
    data: {
      key: `page-${unique()}`,
      name: "Landing",
      kind: "COLLECTION",
      config: { layout: { enabled: true } },
    },
  });
}
async function entryOf(contentTypeId: string) {
  return prisma.entry.create({
    data: {
      contentTypeId,
      title: "Home",
      slug: `s${unique()}`,
      urlEncode: `u${unique()}`,
      status: "DRAFT",
      data: {},
    },
  });
}
async function blockType(
  fields: { key: string; type: "TEXT" | "NUMBER"; readPermission?: string }[] = [],
) {
  const type = await prisma.contentType.create({
    data: { key: `b-${unique()}`, name: "Block", kind: "BLOCK" },
  });
  for (const [index, f] of fields.entries()) {
    const def =
      (await prisma.contentFieldDefinition.findUnique({ where: { key: f.key } })) ??
      (await prisma.contentFieldDefinition.create({
        data: { key: f.key, label: f.key, type: f.type },
      }));
    await prisma.contentTypeField.create({
      data: {
        contentTypeId: type.id,
        fieldId: def.id,
        sortOrder: index,
        readPermission: f.readPermission ?? null,
      },
    });
  }
  return type;
}

describe("PATCH /admin/entries/{id}/blocks/{blockId} — F-181: a restricted editor's save keeps the block fields they could not see", () => {
  it("🔴 F-181: a block field behind a permission the editor lacks survives their save", async () => {
    const editor = await asAdminWithCapability(app, ["content:manage"]);
    const entry = await entryOf((await pageType()).id);
    const type = await blockType([
      { key: "headline", type: "TEXT" },
      { key: "margin", type: "NUMBER", readPermission: "orders.view" },
    ]);
    const column = await prisma.entryColumn.create({
      data: {
        width: 12,
        row: { create: { parentEntryId: entry.id, shape: "12" } },
      },
    });
    const block = await prisma.entryBlock.create({
      data: {
        parentEntryId: entry.id,
        blockTypeId: type.id,
        columnId: column.id,
        data: { headline: "old", margin: 4200 },
      },
    });

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/entries/${entry.id}/blocks/${block.id}`,
      headers: { cookie: editor.cookie },
      payload: { data: { headline: "new" } },
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);

    const stored = await prisma.entryBlock.findUniqueOrThrow({ where: { id: block.id } });
    expect(stored.data).toEqual({ headline: "new", margin: 4200 });
  });

  it("🔴 F-181: a key the ENTRY type withholds is preserved too, which is how the page read hides it", async () => {
    const editor = await asAdminWithCapability(app, ["content:manage"]);
    // The page's own type names `margin` behind a permission; the read removes
    // that key from the page's blocks by NAME, so the editor never sees it.
    const pageT = await pageType();
    const def = await prisma.contentFieldDefinition.create({
      data: { key: "margin", label: "margin", type: "NUMBER" },
    });
    await prisma.contentTypeField.create({
      data: {
        contentTypeId: pageT.id,
        fieldId: def.id,
        sortOrder: 0,
        readPermission: "orders.view",
      },
    });
    const entry = await entryOf(pageT.id);
    const type = await blockType([
      { key: "headline", type: "TEXT" },
      { key: "margin", type: "NUMBER" },
    ]);
    const column = await prisma.entryColumn.create({
      data: { width: 12, row: { create: { parentEntryId: entry.id, shape: "12" } } },
    });
    const block = await prisma.entryBlock.create({
      data: {
        parentEntryId: entry.id,
        blockTypeId: type.id,
        columnId: column.id,
        data: { headline: "old", margin: 4200 },
      },
    });

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/entries/${entry.id}/blocks/${block.id}`,
      headers: { cookie: editor.cookie },
      payload: { data: { headline: "new" } },
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    expect((await prisma.entryBlock.findUniqueOrThrow({ where: { id: block.id } })).data).toEqual({
      headline: "new",
      margin: 4200,
    });
    expect(res.body).not.toContain("4200");
  });

  it("F-181: a person who may read every field still replaces the whole data", async () => {
    const root = await asAdmin(app);
    const entry = await entryOf((await pageType()).id);
    const type = await blockType([
      { key: "headline", type: "TEXT" },
      { key: "margin", type: "NUMBER", readPermission: "orders.view" },
    ]);
    const column = await prisma.entryColumn.create({
      data: { width: 12, row: { create: { parentEntryId: entry.id, shape: "12" } } },
    });
    const block = await prisma.entryBlock.create({
      data: {
        parentEntryId: entry.id,
        blockTypeId: type.id,
        columnId: column.id,
        data: { headline: "old", margin: 4200 },
      },
    });
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/entries/${entry.id}/blocks/${block.id}`,
      headers: { cookie: root.cookie },
      payload: { data: { headline: "new", margin: 10 } },
    });
    expect(res.statusCode).toBe(200);
    expect((await prisma.entryBlock.findUniqueOrThrow({ where: { id: block.id } })).data).toEqual({
      headline: "new",
      margin: 10,
    });
  });
});
