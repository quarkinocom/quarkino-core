import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/lib/queue/connection.js", () => ({ createRedisConnection: () => null }));
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => notifyMock);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { runDueContentSchedules } =
  await import("../../src/services/content/content-schedule.service.js");

// T16.3 — scheduling API + the sweep that fires due (un)publishes + ops alert.

describe("content scheduling (T16.3)", () => {
  let app: FastifyInstance;
  let cookie: string;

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
    const admin = await prisma.user.create({
      data: { email: "admin@x.com", role: "ADMIN" },
    });
    await giveSystemRole(admin.id, "super_admin");
    cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  });

  const H = () => ({ cookie });
  const post = (url: string, payload: Record<string, unknown>) =>
    app.inject({ method: "POST", url, headers: H(), payload });
  const patch = (url: string, payload: Record<string, unknown>) =>
    app.inject({ method: "PATCH", url, headers: H(), payload });
  const makeType = (key: string, fields: { id: string }[] = []) =>
    post("/admin/content-types", { key, name: key, kind: "COLLECTION" })
      .then((r) => r.json().contentType)
      .then(async (ct) => {
        for (const f of fields)
          await post(`/admin/content-types/${ct.id}/fields`, { fieldId: f.id });
        return ct;
      });
  const field = (key: string, type: string, config?: Record<string, unknown>) =>
    post("/admin/content-fields", { key, label: key, type, ...(config ? { config } : {}) }).then(
      (r) => r.json().field,
    );
  const createEntry = (contentTypeId: string, slug: string, data: Record<string, unknown> = {}) =>
    post("/admin/entries", { contentTypeId, title: slug, slug, data }).then((r) => r.json().entry);

  const past = () => new Date(Date.now() - 60_000);
  const future = () => new Date(Date.now() + 3_600_000).toISOString();

  it("sets/validates a schedule via PATCH (future only, ordered, clearable)", async () => {
    const type = await makeType("page");
    const entry = await createEntry(type.id, "p");

    // past time → 400
    expect(
      (await patch(`/admin/entries/${entry.id}/schedule`, { publishAt: past().toISOString() }))
        .statusCode,
    ).toBe(400);

    // future publish is accepted; does NOT publish immediately
    const ok = await patch(`/admin/entries/${entry.id}/schedule`, { publishAt: future() });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().entry.scheduledPublishAt).toBeTruthy();
    expect(ok.json().entry.status).toBe("DRAFT");

    // unpublishAt must be after publishAt
    const bad = await patch(`/admin/entries/${entry.id}/schedule`, {
      publishAt: new Date(Date.now() + 7_200_000).toISOString(),
      unpublishAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    expect(bad.statusCode).toBe(400);

    // null clears
    const cleared = await patch(`/admin/entries/${entry.id}/schedule`, { publishAt: null });
    expect(cleared.json().entry.scheduledPublishAt).toBeNull();

    // it was audited
    expect(await prisma.auditLog.count({ where: { action: "entry.schedule" } })).toBeGreaterThan(0);
  });

  it("the sweep publishes a due draft once (idempotent) and leaves a future one", async () => {
    const type = await makeType("page");
    const due = await createEntry(type.id, "due");
    const later = await createEntry(type.id, "later");
    await prisma.entry.update({ where: { id: due.id }, data: { scheduledPublishAt: past() } });
    await prisma.entry.update({
      where: { id: later.id },
      data: { scheduledPublishAt: new Date(Date.now() + 3_600_000) },
    });

    const first = await runDueContentSchedules(new Date());
    expect(first.published).toBe(1);
    const dueRow = await prisma.entry.findUnique({ where: { id: due.id } });
    expect(dueRow?.status).toBe("PUBLISHED");
    expect(dueRow?.scheduledPublishAt).toBeNull();
    expect(
      await prisma.entryVersion.count({ where: { entryId: due.id, event: "SCHEDULED_PUBLISH" } }),
    ).toBe(1);
    // the future one is untouched
    expect((await prisma.entry.findUnique({ where: { id: later.id } }))?.status).toBe("DRAFT");

    // running again publishes nothing (the field was cleared)
    expect((await runDueContentSchedules(new Date())).published).toBe(0);
  });

  it("🔴 AC3 #861 — a schedule that fires on a LIVE entry does not re-date it", async () => {
    // The scheduled path goes through the same `publishEntry`, so it inherits
    // the rule — and that inheritance is the thing worth pinning, because a
    // second implementation of "publish" is exactly how this defect comes back
    // on a surface nobody re-reads.
    const type = await makeType("page");
    const entry = await createEntry(type.id, "already-live");
    await prisma.entry.update({
      where: { id: entry.id },
      data: { scheduledPublishAt: past() },
    });
    await runDueContentSchedules(new Date());
    const first = await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } });
    expect(first.publishedAt).not.toBeNull();

    // Schedule it again while it is still published — an operator re-announcing
    // a page. TWO things must hold, and the second is the one that survives a
    // change to the first: the sweep does not select it (`findDuePublish` asks
    // for `status: { not: "PUBLISHED" }`), AND the date does not move even so,
    // because the scheduled path publishes through the same `publishEntry` and
    // inherits its rule. A second implementation of "publish" is exactly how
    // #861 would come back on a surface nobody re-reads.
    await new Promise((resolve) => setTimeout(resolve, 25));
    await prisma.entry.update({
      where: { id: entry.id },
      data: { scheduledPublishAt: past() },
    });
    expect((await runDueContentSchedules(new Date())).published).toBe(0);

    const second = await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } });
    expect(second.publishedAt!.getTime()).toBe(first.publishedAt!.getTime());

    // And directly through the repository, bypassing the status guard, so the
    // assertion is about the rule rather than about the query that happens to
    // stop short of it.
    const { publishEntry } = await import("../../src/repositories/content/entry.repository.js");
    await publishEntry(entry.id);
    const third = await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } });
    expect(third.publishedAt!.getTime()).toBe(first.publishedAt!.getTime());
  });

  it("skips an unpublishable due entry, alerts ops, and does not throw", async () => {
    const method = await makeType("method");
    const ref = await field("method", "REFERENCE", { refContentTypeKey: "method" });
    const program = await makeType("program", [ref]);
    const m = await createEntry(method.id, "m"); // left DRAFT → not publishable parent
    const p = await createEntry(program.id, "p", { method: m.id });
    await prisma.entry.update({ where: { id: p.id }, data: { scheduledPublishAt: past() } });

    const result = await runDueContentSchedules(new Date());
    expect(result.published).toBe(0);
    expect(result.skipped).toBe(1);
    expect((await prisma.entry.findUnique({ where: { id: p.id } }))?.status).toBe("DRAFT");
    expect(notifyMock.notify).toHaveBeenCalledWith(
      "content.schedule_failed",
      expect.objectContaining({ entryType: "program" }),
      expect.anything(),
    );
  });

  it("the sweep unpublishes a due published entry", async () => {
    const type = await makeType("page");
    const entry = await createEntry(type.id, "p");
    await post(`/admin/entries/${entry.id}/publish`, {});
    await prisma.entry.update({
      where: { id: entry.id },
      data: { scheduledUnpublishAt: past() },
    });

    const result = await runDueContentSchedules(new Date());
    expect(result.unpublished).toBe(1);
    const row = await prisma.entry.findUnique({ where: { id: entry.id } });
    expect(row?.status).toBe("DRAFT");
    expect(row?.scheduledUnpublishAt).toBeNull();
  });
});
