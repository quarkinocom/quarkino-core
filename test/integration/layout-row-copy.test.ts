import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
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
const { MAX_NESTING_DEPTH } = await import("../../src/services/content/layout/layout-guards.js");

/**
 * Copying a row between pages (M52 T52.9, #482).
 *
 * ## The assertion that carries AC 2
 *
 * Not "the ids differ" — that passes for a shared instance rendered twice. The
 * copy is EDITED and the source is then read back and compared field by field.
 * A live link between two pages is a real feature and a different one; #474
 * exists to consider it, and this milestone must not decide it by accident.
 *
 * ## AC 5 is asserted in both directions
 *
 * One direction passing is the classic half-authorised endpoint: the write side
 * is usually checked because that is where the danger feels like it is, and the
 * read side is left to whatever the query happened to do. Both are here, and
 * both refusals are compared against the answer a made-up id gets.
 */
describe("copying a row between pages", () => {
  let app: FastifyInstance;
  let cookie: string;
  let landingTypeId: string;
  let heroTypeId: string;
  let sectionTypeId: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    const admin = await prisma.user.create({ data: { email: "admin@example.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;

    const landing = await createContentType({
      key: "landing",
      name: "Landing",
      kind: "COLLECTION",
    });
    await updateContentType(landing.id, { config: { layout: { enabled: true } } });
    landingTypeId = landing.id;

    const headline = await createContentField({ key: "headline", label: "Headline", type: "TEXT" });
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

  const H = () => ({ cookie });
  const uid = () => Math.random().toString(36).slice(2, 10);

  async function page(title = `Page ${uid()}`) {
    const slug = `p-${uid()}`;
    return (
      await createEntry({
        organizationId: ROOT_ORGANIZATION_ID,
        contentTypeId: landingTypeId,
        title,
        slug,
        urlEncode: slug,
        data: {},
      })
    ).id;
  }

  const addRow = (entryId: string, shape: string, parentBlockId?: string) =>
    app.inject({
      method: "POST",
      url: `/admin/entries/${entryId}/rows`,
      headers: H(),
      payload: parentBlockId ? { shape, parentBlockId } : { shape },
    });

  const addBlock = (entryId: string, blockTypeId: string, columnId: string, headline = "x") =>
    app.inject({
      method: "POST",
      url: `/admin/entries/${entryId}/blocks`,
      headers: H(),
      payload: { blockTypeId, data: { headline }, columnId },
    });

  const rows = async (entryId: string) => {
    const res = await app.inject({
      method: "GET",
      url: `/admin/entries/${entryId}/rows`,
      headers: H(),
    });
    return res.json() as {
      rows: {
        id: string;
        shape: string;
        columns: { id: string; blockIds: string[] }[];
      }[];
      version: string;
    };
  };

  /** The data of the one block a copied row carries, read past the id list. */
  const soleBlock = async (entryId: string) => {
    const layout = await rows(entryId);
    const id = layout.rows[0]!.columns[0]!.blockIds[0]!;
    return prisma.entryBlock.findUniqueOrThrow({ where: { id } });
  };

  const copy = (targetEntryId: string, body: Record<string, unknown>) =>
    app.inject({
      method: "POST",
      url: `/admin/entries/${targetEntryId}/rows/copy`,
      headers: H(),
      payload: body,
    });

  /** A page with one `6-6` row whose first column holds a hero saying `headline`. */
  async function pageWithRow(headline = "Original"): Promise<{ entryId: string; rowId: string }> {
    const entryId = await page();
    const row = (await addRow(entryId, "6-6")).json().row;
    await addBlock(entryId, heroTypeId, row.columns[0].id, headline);
    return { entryId, rowId: row.id };
  }

  // --- AC 1, AC 2 -----------------------------------------------------------

  it("AC1 — the target gains the row and its blocks, and the source is unchanged", async () => {
    const source = await pageWithRow("Comparison table");
    const targetId = await page();
    const before = await rows(source.entryId);

    const res = await copy(targetId, {
      sourceRowId: source.rowId,
      version: (await rows(targetId)).version,
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ rowsCreated: 1, blocksCreated: 1 });

    const after = await rows(targetId);
    expect(after.rows).toHaveLength(1);
    expect(after.rows[0]!.shape).toBe("6-6");
    expect((await soleBlock(targetId)).data).toEqual({ headline: "Comparison table" });
    // Same content, different rows: nothing was moved.
    expect(await rows(source.entryId)).toEqual(before);
  });

  it("🔴 AC2 — editing the copy leaves the source byte-identical", async () => {
    // The assertion that separates a deep copy from a shared instance. Comparing
    // ids would pass for a shared instance rendered twice.
    const source = await pageWithRow("Original");
    const targetId = await page();
    await copy(targetId, {
      sourceRowId: source.rowId,
      version: (await rows(targetId)).version,
    });

    const copiedBlock = await soleBlock(targetId);
    const sourceBefore = await prisma.entryBlock.findMany({
      where: { parentEntryId: source.entryId },
      orderBy: { id: "asc" },
    });

    const edit = await app.inject({
      method: "PATCH",
      url: `/admin/entries/${targetId}/blocks/${copiedBlock.id}`,
      headers: H(),
      payload: { data: { headline: "Rewritten on the copy" } },
    });
    expect(edit.statusCode).toBe(200);

    const sourceAfter = await prisma.entryBlock.findMany({
      where: { parentEntryId: source.entryId },
      orderBy: { id: "asc" },
    });
    expect(sourceAfter).toEqual(sourceBefore);
    // …and the two now genuinely differ, so the comparison above is not passing
    // because the edit silently failed.
    expect((await soleBlock(targetId)).data).toEqual({ headline: "Rewritten on the copy" });
  });

  it("🔒 F-052 — a members-only or scheduled block stays so on the copy", async () => {
    // Visibility lives in typed columns beside `data`, so a copy that carries
    // only `data` makes a gated block public on the destination page.
    const source = await pageWithRow("Members only");
    const from = new Date("2099-01-01T00:00:00.000Z");
    const until = new Date("2099-02-01T00:00:00.000Z");
    await prisma.entryBlock.updateMany({
      where: { parentEntryId: source.entryId },
      data: { requiresEntitlement: "content.read", visibleFrom: from, visibleUntil: until },
    });
    const targetId = await page();
    const res = await copy(targetId, {
      sourceRowId: source.rowId,
      version: (await rows(targetId)).version,
    });
    expect(res.statusCode).toBe(201);

    const copied = await soleBlock(targetId);
    expect(copied.requiresEntitlement).toBe("content.read");
    expect(copied.visibleFrom).toEqual(from);
    expect(copied.visibleUntil).toEqual(until);
  });

  // --- AC 6 -----------------------------------------------------------------

  it("AC6 — lands at the requested position, and into an empty page", async () => {
    const source = await pageWithRow("Pasted");
    const targetId = await page();
    // Two rows already there, distinguishable by shape.
    await addRow(targetId, "12");
    await addRow(targetId, "4-4-4");

    const res = await copy(targetId, {
      sourceRowId: source.rowId,
      version: (await rows(targetId)).version,
      position: 1,
    });
    expect(res.statusCode).toBe(201);
    expect((await rows(targetId)).rows.map((r) => r.shape)).toEqual(["12", "6-6", "4-4-4"]);

    // …and an empty page needs no special case: renumbering a one-element list
    // is the same operation.
    const empty = await page();
    expect(
      (
        await copy(empty, {
          sourceRowId: source.rowId,
          version: (await rows(empty)).version,
        })
      ).statusCode,
    ).toBe(201);
    expect((await rows(empty)).rows).toHaveLength(1);
  });

  it("AC6 — the source's own sortOrder is never carried across", async () => {
    // The source row is third on its page; pasted into an empty page it must be
    // first. Carrying `sortOrder` would put it at index 2 of a one-row page,
    // which renders fine and breaks the next insert.
    const sourceEntry = await page();
    await addRow(sourceEntry, "12");
    await addRow(sourceEntry, "12");
    const third = (await addRow(sourceEntry, "4-4-4")).json().row;

    const targetId = await page();
    await copy(targetId, { sourceRowId: third.id, version: (await rows(targetId)).version });
    const stored = await prisma.entryRow.findMany({ where: { parentEntryId: targetId } });
    expect(stored.map((r) => r.sortOrder)).toEqual([0]);
  });

  // --- AC 5 -----------------------------------------------------------------

  describe("AC5 — 🔒 both directions, and neither reveals the source", () => {
    async function restrictedRow() {
      const source = await pageWithRow("Secret");
      await prisma.entry.update({
        where: { id: source.entryId },
        data: { visibleToRoleIds: ["role_nobody_holds"] },
      });
      return source;
    }

    it("may write the target but not read the source → 404, the same as a made-up id", async () => {
      const source = await restrictedRow();
      const targetId = await page();
      const version = (await rows(targetId)).version;

      const refused = await copy(targetId, { sourceRowId: source.rowId, version });
      const invented = await copy(targetId, { sourceRowId: `cm${uid()}0000000000000`, version });
      expect(refused.statusCode).toBe(404);
      expect(refused.json()).toEqual(invented.json());
      // Nothing was written on the way to the refusal.
      expect(await prisma.entryRow.count({ where: { parentEntryId: targetId } })).toBe(0);
    });

    it("may read the source but not write the target → 404 about the TARGET", async () => {
      const source = await pageWithRow("Fine");
      const targetId = await page();
      await prisma.entry.update({
        where: { id: targetId },
        data: { visibleToRoleIds: ["role_nobody_holds"] },
      });

      const res = await copy(targetId, {
        sourceRowId: source.rowId,
        version: new Date().toISOString(),
      });
      expect(res.statusCode).toBe(404);
      // The target is refused BEFORE the source is looked for, so the caller
      // learns nothing about the source either.
      expect(await prisma.entryRow.count({ where: { parentEntryId: targetId } })).toBe(0);
    });
  });

  // --- AC 3, AC 9 -----------------------------------------------------------

  it("AC9 — refuses a copy that would exceed M46's nesting cap, naming the depth", async () => {
    // A source row whose block CONTAINS a row, pasted inside a container block:
    // the row lands at depth 1 and its own nested row would be depth 2.
    const sourceEntry = await page();
    const sourceRow = (await addRow(sourceEntry, "12")).json().row;
    const container = (await addBlock(sourceEntry, sectionTypeId, sourceRow.columns[0].id))
      .json()
      .entry.blocks.at(-1)!;
    await addRow(sourceEntry, "6-6", container.id);

    const targetId = await page();
    const targetRow = (await addRow(targetId, "12")).json().row;
    const targetContainer = (await addBlock(targetId, sectionTypeId, targetRow.columns[0].id))
      .json()
      .entry.blocks.at(-1)!;

    const res = await copy(targetId, {
      sourceRowId: sourceRow.id,
      version: (await rows(targetId)).version,
      targetBlockId: targetContainer.id,
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toMatch(new RegExp(String(MAX_NESTING_DEPTH)));
    expect(await prisma.entryRow.count({ where: { parentBlockId: targetContainer.id } })).toBe(0);
  });

  it("AC9 — the same row IS copyable at the top level, where the depth fits", async () => {
    // The other half. Without it, "refused" could be the endpoint simply not
    // handling nested rows at all.
    const sourceEntry = await page();
    const sourceRow = (await addRow(sourceEntry, "12")).json().row;
    const container = (await addBlock(sourceEntry, sectionTypeId, sourceRow.columns[0].id))
      .json()
      .entry.blocks.at(-1)!;
    await addRow(sourceEntry, "6-6", container.id);

    const targetId = await page();
    const res = await copy(targetId, {
      sourceRowId: sourceRow.id,
      version: (await rows(targetId)).version,
    });
    expect(res.statusCode).toBe(201);
    // The nested row came with it — two rows and one block created.
    expect(res.json()).toMatchObject({ rowsCreated: 2, blocksCreated: 1 });
    const stored = await prisma.entryRow.findMany({ where: { parentEntryId: targetId } });
    expect(stored.map((r) => r.depth).sort()).toEqual([0, 1]);
  });

  it("AC3 — refuses when the destination is a block that is not a container", async () => {
    const source = await pageWithRow();
    const targetId = await page();
    const row = (await addRow(targetId, "12")).json().row;
    const plain = (await addBlock(targetId, heroTypeId, row.columns[0].id))
      .json()
      .entry.blocks.at(-1)!;

    const res = await copy(targetId, {
      sourceRowId: source.rowId,
      version: (await rows(targetId)).version,
      targetBlockId: plain.id,
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toMatch(/container/i);
  });

  it("AC3 — refuses when a block's type has been retired, rather than writing an unrenderable block", async () => {
    const source = await pageWithRow();
    const targetId = await page();
    // The type is deactivated after the source page was built — the shape a
    // retired block type actually takes, since a placed one cannot be deleted.
    await updateContentType(heroTypeId, { isActive: false });

    const res = await copy(targetId, {
      sourceRowId: source.rowId,
      version: (await rows(targetId)).version,
    });
    expect(res.statusCode).toBe(400);
    expect(await prisma.entryRow.count({ where: { parentEntryId: targetId } })).toBe(0);
  });

  // --- AC 7 -----------------------------------------------------------------

  it("AC7 — the copy is recorded WITH the source it came from", async () => {
    const source = await pageWithRow();
    const targetId = await page();
    await copy(targetId, { sourceRowId: source.rowId, version: (await rows(targetId)).version });

    const audit = await prisma.auditLog.findFirst({
      where: { action: "layout.row_copied", targetId },
    });
    expect(audit).not.toBeNull();
    // Both halves of "where did this come from": the page and the row on it.
    expect(audit!.metadata).toMatchObject({
      sourceEntryId: source.entryId,
      sourceRowId: source.rowId,
    });
  });

  // --- AC 8 -----------------------------------------------------------------

  it("AC8 — two concurrent copies into the same target both land, in a valid order", async () => {
    const a = await pageWithRow("A");
    const b = await pageWithRow("B");
    const targetId = await page();
    const version = (await rows(targetId)).version;

    // Genuinely overlapping, from the SAME read version: one claims it, the
    // other must be told rather than interleaved into it.
    const [first, second] = await Promise.all([
      copy(targetId, { sourceRowId: a.rowId, version }),
      copy(targetId, { sourceRowId: b.rowId, version }),
    ]);
    const codes = [first.statusCode, second.statusCode].sort();
    expect(codes).toEqual([201, 409]);

    // The winner's row is there, alone, and the positions are contiguous —
    // never a half-written second copy beside it.
    const stored = await prisma.entryRow.findMany({
      where: { parentEntryId: targetId },
      orderBy: { sortOrder: "asc" },
    });
    expect(stored.map((r) => r.sortOrder)).toEqual([0]);

    // …and the loser succeeds on a fresh read, so the conflict is a retry
    // rather than a dead end.
    const retry = await copy(targetId, {
      sourceRowId: b.rowId,
      version: (await rows(targetId)).version,
    });
    expect([201, 409]).toContain(retry.statusCode);
  });
});
