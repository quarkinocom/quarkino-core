import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { createContentType, attachField, updateContentType } =
  await import("../../src/repositories/content/content-type.repository.js");
const { createContentField } =
  await import("../../src/repositories/content/content-field.repository.js");
const { createEntry } = await import("../../src/repositories/content/entry.repository.js");

/**
 * Rows and block widths on a documented grid (M46 T46.1a).
 *
 * The corpus here is deliberately weighted towards the AWKWARD cases rather
 * than the clean two-column split: a shape that sums to twelve and is still not
 * allowed, a reshape that would drop somebody's block, and a row deleted with
 * content in it. Those are the writes that produce a page that renders badly,
 * and the clean split is the one case that was never going to break.
 */
describe("entry layout rows", () => {
  let app: FastifyInstance;
  let adminCookie: string;
  let entryId: string;
  let flatEntryId: string;
  let heroTypeId: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    const admin = await prisma.user.create({ data: { email: "admin@example.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;

    // Layout is opt-in per content type and defaults to OFF (D46.1), so the
    // fixture needs both: a type that asked for it and one that did not.
    const landing = await createContentType({
      key: "landing",
      name: "Landing",
      kind: "COLLECTION",
    });
    await updateContentType(landing.id, { config: { layout: { enabled: true } } });
    const article = await createContentType({
      key: "article",
      name: "Article",
      kind: "COLLECTION",
    });

    entryId = (
      await createEntry({
        organizationId: ROOT_ORGANIZATION_ID,
        contentTypeId: landing.id,
        title: "Home",
        slug: "home",
        urlEncode: "home",
        data: {},
      })
    ).id;
    flatEntryId = (
      await createEntry({
        organizationId: ROOT_ORGANIZATION_ID,
        contentTypeId: article.id,
        title: "Post",
        slug: "post",
        urlEncode: "post",
        data: {},
      })
    ).id;

    const hero = await createContentType({ key: "hero", name: "Hero", kind: "BLOCK" });
    heroTypeId = hero.id;
    const headline = await createContentField({ key: "headline", label: "Headline", type: "TEXT" });
    await attachField(hero.id, {
      fieldId: headline.id,
      sortOrder: 0,
      required: true,
      labelOverride: null,
      group: null,
    });
  });

  const H = () => ({ cookie: adminCookie });
  const addRow = (shape: string, id = entryId) =>
    app.inject({
      method: "POST",
      url: `/admin/entries/${id}/rows`,
      headers: H(),
      payload: { shape },
    });
  const listRows = (id = entryId) =>
    app.inject({ method: "GET", url: `/admin/entries/${id}/rows`, headers: H() });
  const addBlock = (payload: Record<string, unknown>) =>
    app.inject({ method: "POST", url: `/admin/entries/${entryId}/blocks`, headers: H(), payload });

  it("creates a row from a shape, deriving its columns and their widths (AC4)", async () => {
    const res = await addRow("8-4");
    expect(res.statusCode).toBe(201);
    const row = res.json().row;
    expect(row.shape).toBe("8-4");
    expect(row.columns.map((c: { width: number }) => c.width)).toEqual([8, 4]);
    expect(row.columns.map((c: { sortOrder: number }) => c.sortOrder)).toEqual([0, 1]);
  });

  it("refuses a width combination that sums to twelve but is not an allowed shape (AC1, AC4)", async () => {
    // 5+7 is twelve. The grid still does not accept it, because what is closed
    // is the list of SHAPES, not the arithmetic.
    const res = await addRow("5-7");
    expect(res.statusCode).toBe(400);
    const listed = await listRows();
    expect(listed.json().rows).toHaveLength(0);
  });

  it("rejects a styling property on a row rather than storing it (AC5)", async () => {
    const res = await app.inject({
      method: "POST",
      url: `/admin/entries/${entryId}/rows`,
      headers: H(),
      payload: { shape: "6-6", backgroundColour: "#fff" },
    });
    expect(res.statusCode).toBe(400);
    expect((await listRows()).json().rows).toHaveLength(0);
  });

  it("keeps layout unavailable for a type that has not opted in, and its payload unchanged (AC7 of T46.0a)", async () => {
    expect((await addRow("6-6", flatEntryId)).statusCode).toBe(400);
    expect((await listRows(flatEntryId)).statusCode).toBe(400);

    // The flat surface still works for that type, exactly as before.
    const added = await app.inject({
      method: "POST",
      url: `/admin/entries/${flatEntryId}/blocks`,
      headers: H(),
      payload: { blockTypeId: heroTypeId, data: { headline: "Unchanged" } },
    });
    expect(added.statusCode).toBe(200);
    expect(added.json().entry.blocks).toHaveLength(1);
  });

  it("returns rows and their columns in a stable, deterministic order (AC6)", async () => {
    await addRow("12");
    await addRow("4-4-4");
    await addRow("3-9");
    const first = (await listRows()).json().rows;
    const second = (await listRows()).json().rows;
    expect(first.map((r: { shape: string }) => r.shape)).toEqual(["12", "4-4-4", "3-9"]);
    expect(second).toEqual(first);
  });

  it("gives a block placed without a column a full-width row of its own (AC2)", async () => {
    const added = await addBlock({ blockTypeId: heroTypeId, data: { headline: "Alone" } });
    expect(added.statusCode).toBe(200);
    const blockId = added.json().entry.blocks[0].id;

    const rows = (await listRows()).json().rows;
    expect(rows).toHaveLength(1);
    expect(rows[0].shape).toBe("12");
    expect(rows[0].columns[0].width).toBe(12);
    expect(rows[0].columns[0].blockIds).toEqual([blockId]);
  });

  it("makes a block with no column impossible at the database level (AC2)", async () => {
    // The service never writes one; this asserts that nothing else could
    // either, which is the difference between "we do not create orphans" and
    // "an orphan cannot exist".
    await expect(
      prisma.$executeRawUnsafe(
        `INSERT INTO "entry_blocks" ("id","parent_entry_id","block_type_id","sort_order","data","column_id","created_at","updated_at")
         VALUES ('orphan', $1, $2, 0, '{}'::jsonb, NULL, NOW(), NOW())`,
        entryId,
        heroTypeId,
      ),
    ).rejects.toThrow();
  });

  it("keeps the block type's delete protection while it is still placed (AC3)", async () => {
    await addBlock({ blockTypeId: heroTypeId, data: { headline: "Placed" } });
    const res = await app.inject({
      method: "DELETE",
      url: `/admin/content-types/${heroTypeId}`,
      headers: H(),
    });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(await prisma.contentType.findUnique({ where: { id: heroTypeId } })).not.toBeNull();
  });

  it("refuses a reshape that would drop an occupied column, naming how many blocks (AC1)", async () => {
    const row = (await addRow("6-6")).json().row;
    await addBlock({
      blockTypeId: heroTypeId,
      data: { headline: "Second column" },
      columnId: row.columns[1].id,
    });

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/entries/${entryId}/rows/${row.id}`,
      headers: H(),
      payload: { shape: "12" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toMatch(/1/);

    // Nothing moved, and the row is still the shape it was.
    const after = (await listRows()).json().rows[0];
    expect(after.shape).toBe("6-6");
    expect(after.columns).toHaveLength(2);
  });

  it("reshapes a row whose vacated columns are empty, keeping the surviving column's blocks", async () => {
    const row = (await addRow("6-6")).json().row;
    await addBlock({
      blockTypeId: heroTypeId,
      data: { headline: "Kept" },
      columnId: row.columns[0].id,
    });

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/entries/${entryId}/rows/${row.id}`,
      headers: H(),
      payload: { shape: "12" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().row.columns).toHaveLength(1);
    expect(res.json().row.columns[0].width).toBe(12);
    expect(res.json().row.columns[0].blockIds).toHaveLength(1);
  });

  it("refuses to delete a row that still holds blocks unless the caller confirms", async () => {
    const row = (await addRow("12")).json().row;
    await addBlock({
      blockTypeId: heroTypeId,
      data: { headline: "In the way" },
      columnId: row.columns[0].id,
    });

    const refused = await app.inject({
      method: "DELETE",
      url: `/admin/entries/${entryId}/rows/${row.id}`,
      headers: H(),
    });
    expect(refused.statusCode).toBe(400);
    expect((await listRows()).json().rows).toHaveLength(1);

    const forced = await app.inject({
      method: "DELETE",
      url: `/admin/entries/${entryId}/rows/${row.id}?force=true`,
      headers: H(),
    });
    expect(forced.statusCode).toBe(204);
    expect((await listRows()).json().rows).toHaveLength(0);
    // The cascade is the backstop: no orphan block survives its row.
    expect(await prisma.entryBlock.count({ where: { parentEntryId: entryId } })).toBe(0);
  });

  it("404s for a row that belongs to another entry", async () => {
    const other = await createEntry({
      organizationId: ROOT_ORGANIZATION_ID,
      contentTypeId: (await prisma.contentType.findUniqueOrThrow({ where: { key: "landing" } })).id,
      title: "Other",
      slug: "other",
      urlEncode: "other",
      data: {},
    });
    const row = (await addRow("12", other.id)).json().row;
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/entries/${entryId}/rows/${row.id}`,
      headers: H(),
      payload: { shape: "6-6" },
    });
    expect(res.statusCode).toBe(404);
  });
});
