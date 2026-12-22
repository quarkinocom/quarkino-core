import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Blocks, round 2 (issue #14: F-373, F-374).
 */
vi.mock("../../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks } = await import("../../helpers/queue-mocks.js");
  return makeQueueMocks();
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
const { pageType, entryOf, blockTypeWithText, blockOn } =
  await import("../../helpers/editorial-r2.js");

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => resetDatabase());

describe("PATCH /admin/entries/{id}/blocks/{blockId} — F-373: the period is judged on the merged dates", () => {
  it("🔴 F-373: a one-sided change that would make the stored period backwards is refused", async () => {
    const admin = await asAdmin(app);
    const entry = await entryOf((await pageType()).id);
    const type = await blockTypeWithText();
    const block = await blockOn(entry.id, type.id, {
      visibleFrom: new Date("2027-03-01T00:00:00Z"),
      visibleUntil: new Date("2027-04-01T00:00:00Z"),
    });
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/entries/${entry.id}/blocks/${block.id}`,
      headers: { cookie: admin.cookie },
      payload: { data: { headline: "x" }, visibleUntil: "2027-02-01T00:00:00Z" },
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(400);
    expect(res.body).toContain("block.window_backwards");
    const stored = await prisma.entryBlock.findUniqueOrThrow({ where: { id: block.id } });
    expect(stored.visibleUntil?.toISOString()).toBe("2027-04-01T00:00:00.000Z");
  });

  it("F-373: a one-sided change that keeps the period forwards is stored", async () => {
    const admin = await asAdmin(app);
    const entry = await entryOf((await pageType()).id);
    const type = await blockTypeWithText();
    const block = await blockOn(entry.id, type.id, {
      visibleFrom: new Date("2027-03-01T00:00:00Z"),
      visibleUntil: new Date("2027-04-01T00:00:00Z"),
    });
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/entries/${entry.id}/blocks/${block.id}`,
      headers: { cookie: admin.cookie },
      payload: { data: { headline: "x" }, visibleUntil: "2027-05-01T00:00:00Z" },
    });
    expect(res.statusCode).toBe(200);
  });
});

describe("blocks /admin/entries/{id}/blocks — F-374: every block write leaves an audit row", () => {
  it("🔴 F-374: create, update, reorder and delete each write one row naming the entry and the block", async () => {
    const admin = await asAdmin(app);
    const entry = await entryOf((await pageType()).id);
    const type = await blockTypeWithText();
    const headers = { cookie: admin.cookie };

    const created = await app.inject({
      method: "POST",
      url: `/admin/entries/${entry.id}/blocks`,
      headers,
      payload: { blockTypeId: type.id, data: { headline: "one" } },
    });
    expect(created.statusCode, created.body.slice(0, 200)).toBe(200);
    const blockId = (
      await prisma.entryBlock.findFirstOrThrow({ where: { parentEntryId: entry.id } })
    ).id;
    await app.inject({
      method: "PATCH",
      url: `/admin/entries/${entry.id}/blocks/${blockId}`,
      headers,
      payload: { data: { headline: "two" } },
    });
    await app.inject({
      method: "PATCH",
      url: `/admin/entries/${entry.id}/blocks/reorder`,
      headers,
      payload: { blockIds: [blockId] },
    });
    await app.inject({
      method: "DELETE",
      url: `/admin/entries/${entry.id}/blocks/${blockId}`,
      headers,
    });

    const rows = await prisma.auditLog.findMany({
      where: { action: "entry_block.write", targetId: entry.id },
      orderBy: { createdAt: "asc" },
    });
    expect(rows.map((r) => (r.metadata as { operation: string }).operation)).toEqual([
      "create",
      "update",
      "reorder",
      "delete",
    ]);
    const update = rows[1]!.metadata as { before: unknown; after: unknown; blockId: string };
    expect(update.blockId).toBe(blockId);
    expect(update.before).toEqual({ headline: "one" });
    expect(update.after).toEqual({ headline: "two" });
  });
});
