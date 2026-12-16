import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/lib/queue/connection.js", () => ({ createRedisConnection: () => null }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T16.2 — entry versioning on write + history read + rollback.

describe("entry versions + rollback (T16.2)", () => {
  let app: FastifyInstance;
  let cookie: string;
  let adminId: string;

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
    adminId = admin.id;
    cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  });

  const H = () => ({ cookie });
  const post = (url: string, payload: Record<string, unknown>) =>
    app.inject({ method: "POST", url, headers: H(), payload });
  const patch = (url: string, payload: Record<string, unknown>) =>
    app.inject({ method: "PATCH", url, headers: H(), payload });
  const get = (url: string) => app.inject({ method: "GET", url, headers: H() });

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

  it("accrues a version on each save/publish, newest-first with author + event", async () => {
    const type = await makeType("page");
    const entry = await createEntry(type.id, "p"); // SAVE v1
    await patch(`/admin/entries/${entry.id}`, { title: "Edited" }); // SAVE v2
    await post(`/admin/entries/${entry.id}/publish`, {}); // PUBLISH v3

    const body = (await get(`/admin/entries/${entry.id}/versions`)).json();
    expect(body.total).toBe(3);
    expect(body.versions.map((v: { event: string }) => v.event)).toEqual([
      "PUBLISH",
      "SAVE",
      "SAVE",
    ]);
    expect(body.versions[0].createdById).toBe(adminId);
    expect(body.versions.map((v: { versionNumber: number }) => v.versionNumber)).toEqual([3, 2, 1]);
  });

  it("rolls back to a version, restoring fields as DRAFT and appending a ROLLBACK version", async () => {
    const type = await makeType("page");
    const overview = await field("overview", "TEXT");
    await post(`/admin/content-types/${type.id}/fields`, { fieldId: overview.id });

    const entry = await createEntry(type.id, "p", { overview: "first" }); // v1
    await patch(`/admin/entries/${entry.id}`, { data: { overview: "second" } }); // v2
    await post(`/admin/entries/${entry.id}/publish`, {}); // v3 PUBLISH

    const versions = (await get(`/admin/entries/${entry.id}/versions`)).json().versions;
    const v1 = versions.find((v: { versionNumber: number }) => v.versionNumber === 1);

    const res = await post(`/admin/entries/${entry.id}/versions/${v1.id}/rollback`, {});
    expect(res.statusCode).toBe(200);
    expect(res.json().entry).toMatchObject({ status: "DRAFT", data: { overview: "first" } });

    // history is append-only: a ROLLBACK version is added, nothing removed
    const after = (await get(`/admin/entries/${entry.id}/versions`)).json();
    expect(after.total).toBe(4);
    expect(after.versions[0].event).toBe("ROLLBACK");

    // it was audited
    const audits = await prisma.auditLog.findMany({ where: { action: "entry.rollback" } });
    expect(audits).toHaveLength(1);
    expect(audits[0]?.targetId).toBe(entry.id);
  });

  it("re-syncs references from the restored snapshot", async () => {
    const method = await makeType("method");
    const ref = await field("method", "REFERENCE", { refContentTypeKey: "method" });
    const program = await makeType("program", [ref]);
    const m = await createEntry(method.id, "m");
    await post(`/admin/entries/${m.id}/publish`, {});

    const p = await createEntry(program.id, "p", { method: m.id }); // v1 has the ref
    await patch(`/admin/entries/${p.id}`, { data: {} }); // v2 drops it → edge removed
    expect(await prisma.entryReference.count({ where: { fromEntryId: p.id } })).toBe(0);

    const v1 = (await get(`/admin/entries/${p.id}/versions`))
      .json()
      .versions.find((v: { versionNumber: number }) => v.versionNumber === 1);
    await post(`/admin/entries/${p.id}/versions/${v1.id}/rollback`, {});
    // the edge is re-linked from the restored data
    expect(
      await prisma.entryReference.count({ where: { fromEntryId: p.id, toEntryId: m.id } }),
    ).toBe(1);
  });

  it("422s a rollback whose snapshot is no longer valid", async () => {
    const method = await makeType("method");
    const ref = await field("method", "REFERENCE", { refContentTypeKey: "method" });
    const program = await makeType("program", [ref]);
    const m = await createEntry(method.id, "m");
    const p = await createEntry(program.id, "p", { method: m.id }); // v1 references m
    await patch(`/admin/entries/${p.id}`, { data: {} }); // v2

    const v1 = (await get(`/admin/entries/${p.id}/versions`))
      .json()
      .versions.find((v: { versionNumber: number }) => v.versionNumber === 1);
    await prisma.entryReference.deleteMany({ where: { toEntryId: m.id } });
    await prisma.entry.delete({ where: { id: m.id } }); // the referenced entry is gone
    const res = await post(`/admin/entries/${p.id}/versions/${v1.id}/rollback`, {});
    expect(res.statusCode).toBe(422);
  });

  it("404s a version that belongs to another entry, and guards the routes", async () => {
    const type = await makeType("page");
    const a = await createEntry(type.id, "a");
    const b = await createEntry(type.id, "b");
    const bVersion = (await get(`/admin/entries/${b.id}/versions`)).json().versions[0];

    expect(
      (await post(`/admin/entries/${a.id}/versions/${bVersion.id}/rollback`, {})).statusCode,
    ).toBe(404);

    // 401 without a token; 403 for a non-content admin
    expect(
      (await app.inject({ method: "GET", url: `/admin/entries/${a.id}/versions` })).statusCode,
    ).toBe(401);
    const support = await prisma.user.create({
      data: { email: "s@x.com", role: "ADMIN" },
    });
    await giveSystemRole(support.id, "support");
    const res = await app.inject({
      method: "GET",
      url: `/admin/entries/${a.id}/versions`,
      headers: { cookie: `access_token=${app.jwt.sign({ userId: support.id })}` },
    });
    expect(res.statusCode).toBe(403);
  });

  it("prunes history to content_version_keep", async () => {
    await prisma.setting.create({
      data: {
        key: "content_version_keep",
        group: "frontend",
        label: "keep",
        type: "NUMBER",
        value: 2,
      },
    });
    const type = await makeType("page");
    const entry = await createEntry(type.id, "p"); // v1
    await patch(`/admin/entries/${entry.id}`, { title: "b" });
    await patch(`/admin/entries/${entry.id}`, { title: "c" });
    await patch(`/admin/entries/${entry.id}`, { title: "d" });
    // capped at 2 newest
    expect(await prisma.entryVersion.count({ where: { entryId: entry.id } })).toBe(2);
  });
});
