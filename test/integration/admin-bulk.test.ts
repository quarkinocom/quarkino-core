import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { InjectBody } from "../helpers/http.js";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { hashPassword } = await import("../../src/utils/password.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");
const { generateTotpSecret } = await import("../../src/lib/security/totp.js");

interface BulkResult {
  processed: number;
  succeeded: number;
  failed: number;
  dryRun: boolean;
  results: { id: string; ok: boolean; error?: string }[];
}

describe("bulk actions (M21 T21.5)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    vi.clearAllMocks();
  });

  async function admin(adminRole: "EDITOR" | null): Promise<string> {
    const u = await prisma.user.create({
      data: { email: `a-${Math.random().toString(36).slice(2)}@x.com`, role: "ADMIN" },
    });
    await giveSystemRole(u.id, (adminRole ?? "SUPER_ADMIN").toLowerCase());
    return `access_token=${app.jwt.sign({ userId: u.id })}`;
  }

  const bulk = (cookie: string, resource: string, body: InjectBody) =>
    app.inject({
      method: "POST",
      url: `/admin/bulk/${resource}`,
      headers: { cookie },
      payload: body,
    });

  async function draftEntries(n: number): Promise<string[]> {
    const type = await prisma.contentType.create({
      data: { key: `t-${Math.random().toString(36).slice(2)}`, name: "T", kind: "COLLECTION" },
    });
    const ids: string[] = [];
    for (let i = 0; i < n; i += 1) {
      const e = await prisma.entry.create({
        data: {
          contentTypeId: type.id,
          title: `E${i}`,
          slug: `e-${Math.random().toString(36).slice(2)}`,
          status: "DRAFT",
          data: {},
        },
      });
      ids.push(e.id);
    }
    return ids;
  }

  it("publishes a batch of entries → all succeed", async () => {
    const cookie = await admin(null);
    const ids = await draftEntries(3);
    const res = await bulk(cookie, "entries", { action: "publish", ids });
    expect(res.statusCode).toBe(200);
    const body = res.json() as BulkResult;
    expect(body).toMatchObject({ processed: 3, succeeded: 3, failed: 0 });
    expect(await prisma.entry.count({ where: { status: "PUBLISHED" } })).toBe(3);
  });

  it("partial success: a bad id fails alone, the rest still publish (200)", async () => {
    const cookie = await admin(null);
    const ids = await draftEntries(2);
    const res = await bulk(cookie, "entries", {
      action: "publish",
      ids: [...ids, "does-not-exist"],
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as BulkResult;
    expect(body).toMatchObject({ processed: 3, succeeded: 2, failed: 1 });
    expect(body.results.find((r) => r.id === "does-not-exist")).toMatchObject({ ok: false });
    // A partial failure fires exactly one ops summary (D1).
    expect(mockNotify.notify).toHaveBeenCalledTimes(1);
    expect(mockNotify.notify).toHaveBeenCalledWith(
      "admin.bulk_action",
      expect.objectContaining({ resource: "entries", action: "publish" }),
      expect.anything(),
    );
  });

  it("403 without the resource/action capability", async () => {
    const editor = await admin("EDITOR"); // no users:manage
    expect((await bulk(editor, "users", { action: "deactivate", ids: ["x"] })).statusCode).toBe(
      403,
    );
  });

  it("400 for unknown resource, unknown action, empty ids, over-cap", async () => {
    const cookie = await admin(null);
    expect((await bulk(cookie, "nope", { action: "publish", ids: ["x"] })).statusCode).toBe(400);
    expect((await bulk(cookie, "entries", { action: "explode", ids: ["x"] })).statusCode).toBe(400);
    expect((await bulk(cookie, "entries", { action: "publish", ids: [] })).statusCode).toBe(400);
    const many = Array.from({ length: 201 }, (_, i) => `id-${i}`);
    expect((await bulk(cookie, "entries", { action: "publish", ids: many })).statusCode).toBe(400);
  });

  it("de-duplicates ids", async () => {
    const cookie = await admin(null);
    const [id] = await draftEntries(1);
    const res = await bulk(cookie, "entries", { action: "publish", ids: [id!, id!, id!] });
    expect((res.json() as BulkResult).processed).toBe(1);
  });

  it("dryRun validates + counts without mutating", async () => {
    const cookie = await admin(null);
    const ids = await draftEntries(2);
    const res = await bulk(cookie, "entries", { action: "publish", ids, dryRun: true });
    const body = res.json() as BulkResult;
    expect(body).toMatchObject({ processed: 2, succeeded: 0, dryRun: true, results: [] });
    expect(await prisma.entry.count({ where: { status: "PUBLISHED" } })).toBe(0); // untouched
    expect(mockNotify.notify).not.toHaveBeenCalled();
  });

  it("writes one summary audit row for the batch", async () => {
    const cookie = await admin(null);
    const ids = await draftEntries(2);
    await bulk(cookie, "entries", { action: "publish", ids });
    expect(await prisma.auditLog.count({ where: { action: "bulk.entries.publish" } })).toBe(1);
  });

  it("suppresses per-order customer emails on a bulk order advance (D1)", async () => {
    const cookie = await admin(null);
    const mk = (n: string) =>
      prisma.order.create({
        data: {
          orderNumber: n,
          email: `${n}@x.com`,
          subtotalCents: 100,
          totalCents: 100,
          netCents: 82,
          vatCents: 18,
          stateKey: "paid",
        },
      });
    const o1 = await mk("ORD-A");
    const o2 = await mk("ORD-B");
    const res = await bulk(cookie, "orders", {
      action: "advance",
      ids: [o1.id, o2.id],
      params: { status: "handed_to_courier" },
    });
    expect((res.json() as BulkResult).succeeded).toBe(2);
    // No per-order stage email, and (small all-success batch) no ops summary either.
    expect(mockNotify.notify).not.toHaveBeenCalled();
  });

  it("400 when a bulk order advance is given an invalid status param", async () => {
    const cookie = await admin(null);
    const res = await bulk(cookie, "orders", {
      action: "advance",
      ids: ["x"],
      params: { status: "NONSENSE" },
    });
    expect(res.statusCode).toBe(400);
  });

  it("lists the actions the admin may run on a resource", async () => {
    const cookie = await admin(null);
    const res = await app.inject({
      method: "GET",
      url: "/admin/bulk/entries/actions",
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    expect((res.json().actions as { action: string }[]).map((a) => a.action)).toEqual(
      expect.arrayContaining(["publish", "unpublish", "delete"]),
    );
    // A resource the admin can't manage → 403 (EDITOR on users).
    const editor = await admin("EDITOR");
    const forbidden = await app.inject({
      method: "GET",
      url: "/admin/bulk/users/actions",
      headers: { cookie: editor },
    });
    expect(forbidden.statusCode).toBe(403);
  });

  it("inherits the step-up wall when the admin's 2FA policy is required", async () => {
    await prisma.setting.create({
      data: {
        key: "two_factor_policy",
        group: "security",
        label: "p",
        type: "TEXT",
        value: JSON.stringify({ super_admin: "required" }),
      },
    });
    const su = await prisma.user.create({
      data: {
        email: "req@x.com",
        role: "ADMIN",
        passwordHash: await hashPassword("correct horse battery staple"),
        twoFactorSecret: encryptSecret(generateTotpSecret()),
        twoFactorEnabledAt: new Date(),
      },
    });
    await giveSystemRole(su.id, "super_admin");
    // The policy is read from the roles the account HOLDS (#537).
    await giveSystemRole(su.id, "super_admin");
    const res = await bulk(`access_token=${app.jwt.sign({ userId: su.id })}`, "entries", {
      action: "publish",
      ids: ["x"],
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("STEP_UP_REQUIRED");
  });
});
