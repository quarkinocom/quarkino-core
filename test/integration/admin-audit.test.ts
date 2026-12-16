import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T4.15 — every guarded admin mutation writes an audit row; the trail is
// listable, filterable, admin-only, and stores ids/flags (no PII).

describe("admin audit log (T4.15)", () => {
  let app: FastifyInstance;
  let adminId: string;
  let adminCookie: string;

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
    const admin = await prisma.user.create({ data: { email: "admin@x.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    adminId = admin.id;
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  });

  const H = () => ({ cookie: adminCookie });

  it("records a user deactivation with actor + action + target", async () => {
    const buyer = await prisma.user.create({ data: { email: "buyer@x.com" } });
    await app.inject({
      method: "POST",
      url: `/admin/users/${buyer.id}/deactivate`,
      headers: H(),
    });

    const rows = await prisma.auditLog.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorId: adminId,
      action: "user.deactivate",
      targetType: "user",
      targetId: buyer.id,
    });
  });

  it("records a setting create + a role change (one row each)", async () => {
    await app.inject({
      method: "POST",
      url: "/admin/settings",
      headers: H(),
      payload: {
        key: "site_title",
        group: "general",
        label: "Title",
        type: "TEXT",
        value: "Demo Site",
      },
    });
    const customer = await prisma.user.create({ data: { email: "promote@x.com" } });
    await app.inject({
      method: "PATCH",
      url: `/admin/users/${customer.id}/role`,
      headers: H(),
      payload: { role: "ADMIN", password: "a-strong-passphrase" },
    });

    const settingRows = await prisma.auditLog.findMany({ where: { action: "setting.create" } });
    expect(settingRows).toHaveLength(1);
    expect(settingRows[0]?.targetId).toBe("site_title");

    const roleRows = await prisma.auditLog.findMany({ where: { action: "user.role_change" } });
    expect(roleRows).toHaveLength(1);
    expect(roleRows[0]?.metadata).toMatchObject({ role: "ADMIN" });
    // No password/secret leaks into the metadata.
    expect(JSON.stringify(roleRows[0]?.metadata)).not.toContain("passphrase");
  });

  // --- the list contract (#544 T544.3) --------------------------------------

  it("bounds the trail by a date range — the question an audit log exists for", async () => {
    const buyer = await prisma.user.create({ data: { email: "range@x.com" } });
    await app.inject({ method: "POST", url: `/admin/users/${buyer.id}/deactivate`, headers: H() });
    // Backdate the one row so a window can exclude it.
    await prisma.auditLog.updateMany({ data: { createdAt: new Date("2020-06-15T12:00:00Z") } });
    await app.inject({ method: "POST", url: `/admin/users/${buyer.id}/activate`, headers: H() });

    const inWindow = await app.inject({
      method: "GET",
      url: "/admin/audit-logs?createdFrom=2020-01-01&createdTo=2021-01-01",
      headers: H(),
    });
    expect(inWindow.statusCode).toBe(200);
    expect(inWindow.json().total).toBe(1);
    expect(inWindow.json().logs).toHaveLength(1);
    expect(inWindow.json().logs[0].action).toBe("user.deactivate");
  });

  it("refuses a sort that is not declared", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/admin/audit-logs?sort=metadata",
      headers: H(),
    });
    expect(res.statusCode).toBe(400);
  });

  it("names the actor, not just their id (#545)", async () => {
    // The sharpest case in the issue: an audit trail exists to answer "who did
    // this", and it answered with an opaque cuid to the one reader who cannot
    // run a database query.
    const buyer = await prisma.user.create({ data: { email: "named@x.com" } });
    await app.inject({ method: "POST", url: `/admin/users/${buyer.id}/deactivate`, headers: H() });

    const res = await app.inject({ method: "GET", url: "/admin/audit-logs", headers: H() });
    expect(res.statusCode).toBe(200);
    const entry = res.json().logs[0];
    expect(entry.actorId).toBeTruthy(); // the id STAYS — this is additive
    expect(entry.actor).toMatchObject({ id: entry.actorId, deleted: false });
    expect(entry.actor.displayName).not.toBe("");
    expect(entry.actor.displayName).not.toBe(entry.actorId);
  });

  it("shows a tombstone once the actor's account is erased (#545)", async () => {
    // The audit log keeps its actorId through erasure — it is not one of the
    // three relations that get detached — so this is the seam a deleted name
    // could come back through.
    //
    // The erased actor is a THIRD party, not the caller: erasing the admin who
    // is making these requests kills their own session, and the test then fails
    // on a 401 rather than on what it is about. (It did, first time.)
    const author = await prisma.user.create({
      data: { email: "ghost@x.com", firstName: "Ghost", lastName: "Writer" },
    });
    await prisma.auditLog.create({
      data: {
        actorId: author.id,
        action: "setting.update",
        targetType: "setting",
        targetId: "site_title",
      },
    });

    const named = await app.inject({ method: "GET", url: "/admin/audit-logs", headers: H() });
    expect(named.json().logs[0].actor.displayName).toBe("Ghost Writer");

    await prisma.user.update({
      where: { id: author.id },
      data: {
        deletedAt: new Date(),
        firstName: null,
        lastName: null,
        email: `deleted+${author.id}@deleted.invalid`,
      },
    });

    const after = await app.inject({ method: "GET", url: "/admin/audit-logs", headers: H() });
    const entry = after.json().logs[0];
    expect(entry.actorId).toBe(author.id); // the trail still records WHO
    expect(entry.actor.deleted).toBe(true);
    expect(entry.actor.displayName).not.toContain("Ghost");
    expect(entry.actor.displayName).not.toContain("deleted+");
  });

  it("lists the trail newest-first, and filters by action + targetType", async () => {
    const buyer = await prisma.user.create({ data: { email: "b@x.com" } });
    await app.inject({ method: "POST", url: `/admin/users/${buyer.id}/deactivate`, headers: H() });
    await app.inject({ method: "POST", url: `/admin/users/${buyer.id}/activate`, headers: H() });

    const all = await app.inject({ method: "GET", url: "/admin/audit-logs", headers: H() });
    expect(all.statusCode).toBe(200);
    const body = all.json();
    expect(body.total).toBe(2);
    // Newest first: activate came after deactivate.
    expect(body.logs[0].action).toBe("user.activate");

    const filtered = await app.inject({
      method: "GET",
      url: "/admin/audit-logs?action=user.deactivate",
      headers: H(),
    });
    expect(filtered.json().total).toBe(1);
    expect(filtered.json().logs[0].action).toBe("user.deactivate");

    const byType = await app.inject({
      method: "GET",
      url: "/admin/audit-logs?targetType=setting",
      headers: H(),
    });
    expect(byType.json().total).toBe(0);
  });

  it("paginates", async () => {
    const buyer = await prisma.user.create({ data: { email: "p@x.com" } });
    await app.inject({ method: "POST", url: `/admin/users/${buyer.id}/deactivate`, headers: H() });
    await app.inject({ method: "POST", url: `/admin/users/${buyer.id}/activate`, headers: H() });

    const page1 = await app.inject({
      method: "GET",
      url: "/admin/audit-logs?page=1&pageSize=1",
      headers: H(),
    });
    expect(page1.json().logs).toHaveLength(1);
    expect(page1.json().total).toBe(2);
  });

  it("is admin-only: 401 without a token, 403 for a customer", async () => {
    const c = await prisma.user.create({ data: { email: "c@x.com" } });
    const cCookie = `access_token=${app.jwt.sign({ userId: c.id })}`;
    expect((await app.inject({ method: "GET", url: "/admin/audit-logs" })).statusCode).toBe(401);
    expect(
      (await app.inject({ method: "GET", url: "/admin/audit-logs", headers: { cookie: cCookie } }))
        .statusCode,
    ).toBe(403);
  });
});
