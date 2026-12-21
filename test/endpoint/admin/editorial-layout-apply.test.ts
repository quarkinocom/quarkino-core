import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Layout templates (issue #14: F-182).
 *
 * F-182 is proved by the rows of the page after an apply, and after an apply
 * that failed half-way (a real database refusal, raised by a trigger).
 */
vi.mock("../../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks } = await import("../../helpers/queue-mocks.js");
  return makeQueueMocks();
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");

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

describe("POST /admin/entries/{id}/layout/apply — F-182: applying a template is one transaction and copies every depth", () => {
  /** A template: one top-level row holding a container block with a nested row holding a leaf. */
  async function nestedTemplate(leafData: Record<string, unknown> | null = null) {
    const container = await blockType();
    const leaf = await blockType();
    const template = await prisma.layoutTemplate.create({
      data: { key: `t-${unique()}`, name: "Nested" },
    });
    const top = await prisma.layoutTemplateRow.create({
      data: { templateId: template.id, shape: "12", depth: 0 },
    });
    const topCol = await prisma.layoutTemplateColumn.create({ data: { rowId: top.id, width: 12 } });
    const host = await prisma.layoutTemplateBlock.create({
      data: {
        columnId: topCol.id,
        blockTypeId: container.id,
        ...(leafData ? { data: leafData as object } : {}),
      },
    });
    const inner = await prisma.layoutTemplateRow.create({
      data: { templateId: template.id, shape: "6-6", depth: 1, parentBlockId: host.id },
    });
    for (const width of [6, 6]) {
      const col = await prisma.layoutTemplateColumn.create({ data: { rowId: inner.id, width } });
      await prisma.layoutTemplateBlock.create({
        data: {
          columnId: col.id,
          blockTypeId: leaf.id,
          ...(leafData ? { data: leafData as object } : {}),
        },
      });
    }
    return template;
  }

  it("🔴 F-182: a template with a nested row is copied at every depth, under its parent block", async () => {
    const { cookie } = await asAdmin(app);
    const entry = await entryOf((await pageType()).id);
    const template = await nestedTemplate();

    const res = await app.inject({
      method: "POST",
      url: `/admin/entries/${entry.id}/layout/apply`,
      headers: { cookie },
      payload: { templateId: template.id },
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);

    const rows = await prisma.entryRow.findMany({
      where: { parentEntryId: entry.id },
      orderBy: { depth: "asc" },
    });
    expect(rows.map((r) => [r.depth, r.shape])).toEqual([
      [0, "12"],
      [1, "6-6"],
    ]);
    const blocks = await prisma.entryBlock.findMany({ where: { parentEntryId: entry.id } });
    expect(blocks).toHaveLength(3);
    const container = blocks.find((b) => b.id === rows[1]!.parentBlockId);
    expect(container, "the nested row hangs under a copied block").toBeDefined();
    expect(rows[0]!.parentBlockId).toBeNull();
    expect(res.json().blocksCreated ?? res.json().applied?.blocksCreated).toBe(3);
  });

  it("🔴 F-182: a replace that fails half-way leaves the page as it was", async () => {
    const { cookie } = await asAdmin(app);
    const entry = await entryOf((await pageType()).id);
    const old = await blockType();
    const column = await prisma.entryColumn.create({
      data: { width: 12, row: { create: { parentEntryId: entry.id, shape: "12" } } },
    });
    await prisma.entryBlock.create({
      data: {
        parentEntryId: entry.id,
        blockTypeId: old.id,
        columnId: column.id,
        data: { keep: "me" },
      },
    });
    const template = await nestedTemplate({ boom: "1" });

    // A real refusal from the database, on the third block the apply writes.
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION f182_boom() RETURNS trigger AS $$
      BEGIN
        IF NEW.data->>'boom' = '1' THEN RAISE EXCEPTION 'f182 forced failure'; END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(
      `CREATE TRIGGER f182_boom BEFORE INSERT ON entry_blocks FOR EACH ROW EXECUTE FUNCTION f182_boom()`,
    );
    try {
      const res = await app.inject({
        method: "POST",
        url: `/admin/entries/${entry.id}/layout/apply`,
        headers: { cookie },
        payload: { templateId: template.id, mode: "replace" },
      });
      expect(res.statusCode).toBeGreaterThanOrEqual(500);
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS f182_boom ON entry_blocks`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS f182_boom()`);
    }

    const rows = await prisma.entryRow.findMany({ where: { parentEntryId: entry.id } });
    expect(rows, "the old composition is still there").toHaveLength(1);
    const blocks = await prisma.entryBlock.findMany({ where: { parentEntryId: entry.id } });
    expect(blocks.map((b) => b.data)).toEqual([{ keep: "me" }]);
    // The audit says a layout was replaced; it must not say so for one that was not.
    expect(await prisma.auditLog.count({ where: { action: "layout.replaced" } })).toBe(0);
  });

  it("F-182: append puts the copied rows after the page's own, and replace swaps them", async () => {
    const { cookie } = await asAdmin(app);
    const entry = await entryOf((await pageType()).id);
    const old = await blockType();
    const column = await prisma.entryColumn.create({
      data: { width: 12, row: { create: { parentEntryId: entry.id, shape: "12" } } },
    });
    await prisma.entryBlock.create({
      data: { parentEntryId: entry.id, blockTypeId: old.id, columnId: column.id, data: {} },
    });
    const template = await nestedTemplate();
    const apply = (mode?: string) =>
      app.inject({
        method: "POST",
        url: `/admin/entries/${entry.id}/layout/apply`,
        headers: { cookie },
        payload: { templateId: template.id, ...(mode ? { mode } : {}) },
      });

    expect((await apply("append")).statusCode).toBe(200);
    const top = await prisma.entryRow.findMany({
      where: { parentEntryId: entry.id, parentBlockId: null },
      orderBy: { sortOrder: "asc" },
    });
    expect(top.map((r) => r.sortOrder)).toEqual([0, 1]);

    const replaced = await apply("replace");
    expect(replaced.statusCode).toBe(200);
    expect(await prisma.entryRow.count({ where: { parentEntryId: entry.id } })).toBe(2);
    expect(await prisma.entryBlock.count({ where: { parentEntryId: entry.id } })).toBe(3);
    expect(await prisma.auditLog.count({ where: { action: "layout.replaced" } })).toBe(1);
  });
});
