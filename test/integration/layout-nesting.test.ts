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
const { listLayoutByEntry } =
  await import("../../src/repositories/content/entry-layout.repository.js");
const { MAX_NESTING_DEPTH } = await import("../../src/services/content/layout/layout-guards.js");

/**
 * Nesting, to a cap of one (M46 T46.1b, D46.1).
 *
 * The precedent never built this — `page_sections` cannot contain sections — so
 * there is nothing to copy and every failure mode is ours to prevent. The three
 * that matter are all here: nesting past the cap, nesting into a block type
 * nobody declared a container, and a container block deleted while it still
 * holds rows.
 */
describe("nested rows", () => {
  let app: FastifyInstance;
  let adminCookie: string;
  let entryId: string;
  let heroTypeId: string;
  let sectionTypeId: string;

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

    const landing = await createContentType({
      key: "landing",
      name: "Landing",
      kind: "COLLECTION",
    });
    await updateContentType(landing.id, { config: { layout: { enabled: true } } });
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

    const headline = await createContentField({ key: "headline", label: "Headline", type: "TEXT" });
    // "hero" is an ordinary block; "section" is declared a container. Which
    // block types may contain others is a DECLARATION, not a universal.
    const hero = await createContentType({ key: "hero", name: "Hero", kind: "BLOCK" });
    const section = await createContentType({ key: "section", name: "Section", kind: "BLOCK" });
    await updateContentType(section.id, {
      config: { layout: { enabled: false, container: true } },
    });
    heroTypeId = hero.id;
    sectionTypeId = section.id;
    for (const type of [hero, section]) {
      await attachField(type.id, {
        fieldId: headline.id,
        sortOrder: 0,
        required: false,
        labelOverride: null,
        group: null,
      });
    }
  });

  const H = () => ({ cookie: adminCookie });
  const addRow = (shape: string, parentBlockId?: string) =>
    app.inject({
      method: "POST",
      url: `/admin/entries/${entryId}/rows`,
      headers: H(),
      payload: parentBlockId ? { shape, parentBlockId } : { shape },
    });
  const addBlock = (blockTypeId: string, columnId: string) =>
    app.inject({
      method: "POST",
      url: `/admin/entries/${entryId}/blocks`,
      headers: H(),
      payload: { blockTypeId, data: { headline: "x" }, columnId },
    });

  /** A top-level row holding one container block; returns both ids. */
  async function containerBlock(): Promise<{ rowId: string; blockId: string }> {
    const row = (await addRow("12")).json().row;
    const entry = (await addBlock(sectionTypeId, row.columns[0].id)).json().entry;
    return { rowId: row.id, blockId: entry.blocks.at(-1)!.id };
  }

  it("nests a row inside a container block, at depth 1", async () => {
    const { blockId } = await containerBlock();
    const res = await addRow("6-6", blockId);
    expect(res.statusCode).toBe(201);
    expect(res.json().row.depth).toBe(1);
    expect(res.json().row.parentBlockId).toBe(blockId);
  });

  it("AC1/AC6: refuses to nest past the cap, naming the depth rather than failing on recursion", async () => {
    const { blockId } = await containerBlock();
    const nested = (await addRow("12", blockId)).json().row;
    // A container block INSIDE the nested row. It is a declared container and
    // it is still refused, because what is capped is the depth, not the type.
    const inner = (await addBlock(sectionTypeId, nested.columns[0].id)).json().entry.blocks.at(-1)!;

    const res = await addRow("6-6", inner.id);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toMatch(new RegExp(String(MAX_NESTING_DEPTH)));
    // Refused at the WRITE: nothing was stored and then rejected at assembly.
    expect(await prisma.entryRow.count({ where: { parentBlockId: inner.id } })).toBe(0);
  });

  it("AC2: refuses to nest inside a block type that is not declared a container", async () => {
    const row = (await addRow("12")).json().row;
    const block = (await addBlock(heroTypeId, row.columns[0].id)).json().entry.blocks.at(-1)!;

    const res = await addRow("6-6", block.id);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toMatch(/hero/);
  });

  it("AC3: a container block deleted takes its rows with it, and leaves no orphan", async () => {
    const { blockId } = await containerBlock();
    const nested = (await addRow("6-6", blockId)).json().row;
    await addBlock(heroTypeId, nested.columns[0].id);

    // Refused first: the cascade is silent and those rows are somebody's work.
    const refused = await app.inject({
      method: "DELETE",
      url: `/admin/entries/${entryId}/blocks/${blockId}`,
      headers: H(),
    });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error.message).toMatch(/1/);

    const forced = await app.inject({
      method: "DELETE",
      url: `/admin/entries/${entryId}/blocks/${blockId}?force=true`,
      headers: H(),
    });
    expect(forced.statusCode).toBe(200);
    // Asserted by a DIRECT orphan query rather than through the read path,
    // because a read path that filters orphans out would hide them.
    expect(await prisma.entryRow.count({ where: { parentBlockId: blockId } })).toBe(0);
    expect(await prisma.entryRow.findMany({ where: { id: nested.id } })).toEqual([]);
    expect(await prisma.entryBlock.count({ where: { columnId: nested.columns[0].id } })).toBe(0);
  });

  it("AC4: reads the whole tree in one query, not one per level", async () => {
    const { blockId } = await containerBlock();
    const nested = (await addRow("6-6", blockId)).json().row;
    await addBlock(heroTypeId, nested.columns[0].id);
    await addRow("4-4-4");

    // Spying on the delegate rather than timing: a timing assertion passes on a
    // fast machine with a per-level read still in it.
    const spy = vi.spyOn(prisma.entryRow, "findMany");
    try {
      const rows = await listLayoutByEntry(entryId);
      expect(spy.mock.calls.length).toBe(1);
      expect(rows.map((r) => r.depth).sort()).toEqual([0, 0, 1]);
    } finally {
      spy.mockRestore();
    }
  });

  it("the database refuses a row whose depth and parenthood disagree", async () => {
    // Neither state is reachable through the service. The constraint is what
    // makes "unreachable" into "impossible".
    await expect(
      prisma.$executeRawUnsafe(
        `INSERT INTO "entry_rows" ("id","parent_entry_id","parent_block_id","depth","shape","sort_order","created_at","updated_at")
         VALUES ('bad1', $1, NULL, 1, '12', 0, NOW(), NOW())`,
        entryId,
      ),
    ).rejects.toThrow();
  });
});
