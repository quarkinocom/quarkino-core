import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";

/**
 * Entry prices and layout rows, round 2 of #14: F-379, F-380, F-381, F-399.
 */
vi.mock("../../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks } = await import("../../helpers/queue-mocks.js");
  return makeQueueMocks();
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability } = await import("../../helpers/actors.js");
const { pageType, entryOf, cachedPage } = await import("../../helpers/editorial-r2.js");

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await prisma.currency.upsert({
    where: { code: "EUR" },
    update: {},
    create: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2 },
  });
});

async function publishedEntry() {
  const type = await pageType();
  return {
    type,
    entry: await entryOf(type.id, { status: "PUBLISHED", publishedAt: new Date() }),
  };
}
const put = (cookie: string, id: string, payload: object) =>
  app.inject({ method: "PUT", url: `/admin/entries/${id}/prices`, headers: { cookie }, payload });

describe("PUT /admin/entries/{id}/prices — F-379: a price write refreshes the composed page", () => {
  it("🔴 F-379: setting and removing a price bust the cached page", async () => {
    const admin = await asAdmin(app);
    const { type, entry } = await publishedEntry();
    const cached = await cachedPage(type.key, entry.slug);
    const saved = await put(admin.cookie, entry.id, { currencyCode: "EUR", amountMinor: 1500 });
    expect(saved.statusCode, saved.body.slice(0, 200)).toBe(200);
    expect(await cached.gone(), "after the write").toBe(true);

    const again = await cachedPage(type.key, entry.slug);
    const del = await app.inject({
      method: "DELETE",
      url: `/admin/entries/${entry.id}/prices/${saved.json().price.id}`,
      headers: { cookie: admin.cookie },
    });
    expect(del.statusCode).toBe(204);
    expect(await again.gone(), "after the delete").toBe(true);
  });
});

/**
 * No capability of the catalogue grants `content.*` without `content_types` (every alias lists
 * both), so a role cannot be minted that separates them; the gate is proved by what each route
 * declares, which is also what `gate-matches-reach.test.ts` compares the reach against.
 */
function gatesOf(file: string): string[] {
  const source = readFileSync(join(process.cwd(), file), "utf8");
  return [...source.matchAll(/fastify\.requirePermission\(\s*"([^"]+)"/g)].map((m) => m[1]!);
}

describe("PUT /admin/entries/{id}/prices — F-380: the entry's own grants price it", () => {
  it("🔴 F-380: every price route asks for content.*, none for content_types.*", async () => {
    const gates = gatesOf("src/routes/admin/entry-prices.routes.ts");
    expect(gates.length).toBeGreaterThan(0);
    expect(gates.filter((g) => !g.startsWith("content.*."))).toEqual([]);
  });

  it("F-380: a content:author role can still read and set a price", async () => {
    const author = await asAdminWithCapability(app, ["content:author"]);
    const { entry } = await publishedEntry();
    const saved = await put(author.cookie, entry.id, { currencyCode: "EUR", amountMinor: 900 });
    expect(saved.statusCode, saved.body.slice(0, 200)).toBe(200);
  });
});

describe("PUT /admin/entries/{id}/prices — F-381: the audit answers what it cost before", () => {
  it("🔴 F-381: the audit row of a change keeps the old and the new amount, list, unit and period", async () => {
    const admin = await asAdmin(app);
    const { entry } = await publishedEntry();
    await put(admin.cookie, entry.id, {
      currencyCode: "EUR",
      amountMinor: 1000,
      validFrom: "2027-01-01T00:00:00.000Z",
    });
    const second = await put(admin.cookie, entry.id, { currencyCode: "EUR", amountMinor: 1200 });
    expect(second.statusCode).toBe(200);
    const rows = await prisma.auditLog.findMany({
      where: { action: "entry_price.write", targetId: entry.id },
      orderBy: { createdAt: "asc" },
    });
    expect(rows).toHaveLength(2);
    const meta = rows[1]!.metadata as {
      before: { amountMinor: number; validFrom: string | null; priceListId: string | null };
      after: { amountMinor: number; validFrom: string | null };
    };
    expect(meta.before.amountMinor).toBe(1000);
    expect(meta.before.validFrom).toBe("2027-01-01T00:00:00.000Z");
    expect(meta.before.priceListId).toBeNull();
    expect(meta.after.amountMinor).toBe(1200);
    expect((rows[0]!.metadata as { before: unknown }).before).toBeNull();

    await app.inject({
      method: "DELETE",
      url: `/admin/entries/${entry.id}/prices/${second.json().price.id}`,
      headers: { cookie: admin.cookie },
    });
    const del = await prisma.auditLog.findFirstOrThrow({
      where: { action: "entry_price.write", targetId: entry.id },
      orderBy: { createdAt: "desc" },
    });
    expect((del.metadata as { before: { amountMinor: number } }).before.amountMinor).toBe(1200);
  });
});

describe("GET and POST /admin/entries/{id}/rows — F-399: rows ask for the entry's grants", () => {
  it("🔴 F-399: every row and layout route asks for content.*, as the block routes do", async () => {
    const gates = gatesOf("src/routes/admin/content-entry-layout.routes.ts");
    expect(gates.length).toBeGreaterThan(0);
    expect(gates.filter((g) => !g.startsWith("content.*."))).toEqual([]);
  });

  it("F-399: a content:author role can list and add rows", async () => {
    const author = await asAdminWithCapability(app, ["content:author"]);
    const entry = await entryOf((await pageType()).id);
    const list = await app.inject({
      method: "GET",
      url: `/admin/entries/${entry.id}/rows`,
      headers: { cookie: author.cookie },
    });
    expect(list.statusCode, list.body.slice(0, 200)).toBe(200);
    const added = await app.inject({
      method: "POST",
      url: `/admin/entries/${entry.id}/rows`,
      headers: { cookie: author.cookie },
      payload: { shape: "12" },
    });
    expect(added.statusCode, added.body.slice(0, 200)).toBe(201);
  });
});

describe("DELETE /admin/entries/{id}/rows/{rowId} — F-398: a forced delete keeps the references right and is audited", () => {
  it("🔴 F-398: the references of the destroyed blocks go, and one audit row counts them", async () => {
    const admin = await asAdmin(app);
    const type = await pageType();
    const target = await entryOf(type.id);
    const entry = await entryOf(type.id);
    const def = await prisma.contentFieldDefinition.create({
      data: {
        key: "target",
        label: "Target",
        type: "REFERENCE",
        config: { refContentTypeKey: type.key },
      },
    });
    const blockType = await prisma.contentType.create({
      data: { key: "promo", name: "Promo", kind: "BLOCK" },
    });
    await prisma.contentTypeField.create({
      data: { contentTypeId: blockType.id, fieldId: def.id, sortOrder: 0 },
    });
    const row = await prisma.entryRow.create({
      data: { parentEntryId: entry.id, shape: "12", columns: { create: { width: 12 } } },
      include: { columns: true },
    });
    await prisma.entryBlock.create({
      data: {
        parentEntryId: entry.id,
        blockTypeId: blockType.id,
        columnId: row.columns[0]!.id,
        data: { target: target.id },
      },
    });
    const { syncEntryReferences } =
      await import("../../../src/services/content/reference.service.js");
    await syncEntryReferences(entry.id);
    expect(await prisma.entryReference.count({ where: { fromEntryId: entry.id } })).toBe(1);

    const res = await app.inject({
      method: "DELETE",
      url: `/admin/entries/${entry.id}/rows/${row.id}?force=true`,
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(204);
    expect(await prisma.entryReference.count({ where: { fromEntryId: entry.id } })).toBe(0);
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: "entry_row.write", targetId: entry.id },
    });
    expect(audit.metadata).toMatchObject({
      operation: "delete",
      rowId: row.id,
      blocks: 1,
      forced: true,
    });
  });

  it("🔴 #263: the audit row holds every destroyed block's type, place and data, nested ones too", async () => {
    const admin = await asAdmin(app);
    const type = await pageType();
    const entry = await entryOf(type.id);
    const blockType = await prisma.contentType.create({
      data: { key: "text", name: "Text", kind: "BLOCK" },
    });
    const rowWith = (parentBlockId: string | null, sortOrder: number) =>
      prisma.entryRow.create({
        data: {
          parentEntryId: entry.id,
          parentBlockId,
          depth: parentBlockId ? 1 : 0,
          sortOrder,
          shape: "6-6",
          columns: {
            create: [
              { width: 6, sortOrder: 0 },
              { width: 6, sortOrder: 1 },
            ],
          },
        },
        include: { columns: { orderBy: { sortOrder: "asc" } } },
      });
    const block = (columnId: string, text: string) =>
      prisma.entryBlock.create({
        data: { parentEntryId: entry.id, blockTypeId: blockType.id, columnId, data: { text } },
      });
    const row = await rowWith(null, 0);
    const first = await block(row.columns[0]!.id, "The first");
    const second = await block(row.columns[1]!.id, "The second");
    const inside = await rowWith(second.id, 0);
    const nested = await block(inside.columns[0]!.id, "Inside the second");
    const other = await rowWith(null, 1);
    await block(other.columns[0]!.id, "Another row's, which stays");

    const res = await app.inject({
      method: "DELETE",
      url: `/admin/entries/${entry.id}/rows/${row.id}?force=true`,
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(204);
    expect(await prisma.entryBlock.count({ where: { parentEntryId: entry.id } })).toBe(1);

    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: "entry_row.write", targetId: entry.id },
    });
    const at = {
      blockTypeId: blockType.id,
      sortOrder: 0,
      requiresEntitlement: null,
      visibleFrom: null,
      visibleUntil: null,
    };
    expect(audit.metadata).toMatchObject({ blocks: 2, forced: true, shape: "6-6", sortOrder: 0 });
    expect((audit.metadata as { destroyed: unknown }).destroyed).toEqual([
      { ...at, blockId: first.id, rowId: row.id, column: 0, data: { text: "The first" } },
      { ...at, blockId: second.id, rowId: row.id, column: 1, data: { text: "The second" } },
      {
        ...at,
        blockId: nested.id,
        rowId: inside.id,
        column: 0,
        data: { text: "Inside the second" },
      },
    ]);
  });
});
