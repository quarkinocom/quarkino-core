import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/** Scheduled publishing, round 2 of #14: F-386, F-387, F-388, F-390. */
vi.mock("../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks } = await import("../helpers/queue-mocks.js");
  return makeQueueMocks();
});
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => notifyMock);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asAdmin } = await import("../helpers/actors.js");
const { pageType, entryOf } = await import("../helpers/editorial-r2.js");
const { runDueContentSchedules } =
  await import("../../src/services/content/content-schedule.service.js");

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

const past = (minutes = 5) => new Date(Date.now() - minutes * 60_000);
const future = () => new Date(Date.now() + 3_600_000).toISOString();
const failedAlerts = () =>
  notifyMock.notify.mock.calls.filter((c) => c[0] === "content.schedule_failed");

describe("PATCH /admin/entries/{id}/schedule — F-390: only what can fire may be scheduled", () => {
  it("🔴 F-390: a publish time on a published entry is 409, on a template 422; an unpublish time is fine", async () => {
    const admin = await asAdmin(app);
    const type = await pageType();
    const live = await entryOf(type.id, { status: "PUBLISHED", publishedAt: new Date() });
    const template = await entryOf(type.id, { isTemplate: true });
    const patch = (id: string, payload: object) =>
      app.inject({
        method: "PATCH",
        url: `/admin/entries/${id}/schedule`,
        headers: { cookie: admin.cookie },
        payload,
      });
    expect((await patch(live.id, { publishAt: future() })).statusCode).toBe(409);
    expect((await patch(template.id, { publishAt: future() })).statusCode).toBe(422);
    expect((await patch(live.id, { unpublishAt: future() })).statusCode).toBe(200);
  });
});

describe("runDueContentSchedules — F-386, F-387, F-388: refusals are told once and passed over", () => {
  async function refusedByAReference(count: number) {
    const type = await pageType();
    const draft = await entryOf(type.id, { title: "Draft target" });
    const refused: string[] = [];
    for (let i = 0; i < count; i++) {
      const entry = await entryOf(type.id, { scheduledPublishAt: past(60 + i) });
      await prisma.entryReference.create({
        data: { fromEntryId: entry.id, toEntryId: draft.id, fieldKey: "target", sortOrder: 0 },
      });
      refused.push(entry.id);
    }
    return { type, refused };
  }

  it("🔴 F-386: the same refusal asks for the same delivery on every sweep, with a key of its own", async () => {
    const { refused } = await refusedByAReference(2);
    await runDueContentSchedules();
    await runDueContentSchedules();
    const keys = failedAlerts().map((c) => c[2]?.dedupeKey as string);
    expect(keys).toHaveLength(4);
    for (const key of keys) {
      expect(typeof key).toBe("string");
      expect(refused.some((id) => key.includes(id))).toBe(true);
    }
    expect(new Set(keys).size, "one key per entry, the same on both sweeps").toBe(2);
  });

  it("🔴 F-387: a scheduled template is refused, told, and not left silent", async () => {
    const type = await pageType();
    const template = await entryOf(type.id, { isTemplate: true, scheduledPublishAt: past() });
    const result = await runDueContentSchedules();
    expect(result.skipped).toBe(1);
    expect(failedAlerts()).toHaveLength(1);
    expect(failedAlerts()[0]![1]).toMatchObject({ reason: expect.stringContaining("template") });
    expect((await prisma.entry.findUniqueOrThrow({ where: { id: template.id } })).status).toBe(
      "DRAFT",
    );
  });

  it("🔴 F-388: 101 refused entries do not hide the one after them", async () => {
    const { type } = await refusedByAReference(101);
    const clean = await entryOf(type.id, { title: "Clean", scheduledPublishAt: past(1) });
    const result = await runDueContentSchedules();
    expect(result.published).toBe(1);
    expect(result.skipped).toBe(101);
    expect((await prisma.entry.findUniqueOrThrow({ where: { id: clean.id } })).status).toBe(
      "PUBLISHED",
    );
  });
});

describe("runDueContentSchedules — #341: an entry that cannot be taken down holds no other", () => {
  it("🔴 the hundred and first is unpublished on time, and the failing ones stay due", async () => {
    const type = await pageType();
    const live = { status: "PUBLISHED" as const, publishedAt: past(600) };
    for (let i = 0; i < 100; i++) {
      await entryOf(type.id, { ...live, title: "Stuck", scheduledUnpublishAt: past(60 + i) });
    }
    const behind = await entryOf(type.id, { ...live, scheduledUnpublishAt: past(1) });
    // The database refuses the write, which is how an unpublish fails.
    await prisma.$executeRawUnsafe(`
      CREATE FUNCTION refuse_stuck() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN RAISE EXCEPTION 'stuck'; END $$`);
    try {
      await prisma.$executeRawUnsafe(`
        CREATE TRIGGER refuse_stuck BEFORE UPDATE ON entries FOR EACH ROW
        WHEN (OLD.title = 'Stuck') EXECUTE FUNCTION refuse_stuck()`);
      expect((await runDueContentSchedules()).unpublished).toBe(1);
    } finally {
      await prisma.$executeRawUnsafe("DROP FUNCTION refuse_stuck() CASCADE");
    }
    const row = await prisma.entry.findUniqueOrThrow({ where: { id: behind.id } });
    expect([row.status, row.scheduledUnpublishAt]).toEqual(["DRAFT", null]);
    expect(await prisma.entry.count({ where: { title: "Stuck", status: "PUBLISHED" } })).toBe(100);
  });
});
