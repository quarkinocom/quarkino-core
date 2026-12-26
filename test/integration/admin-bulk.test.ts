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
const { bustWorkflowCache } = await import("../../src/services/order/workflow/workflow.service.js");
const { hashPassword } = await import("../../src/utils/password.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");
const { generateTotpSecret } = await import("../../src/lib/security/totp.js");

interface BulkResult {
  processed: number;
  succeeded: number;
  failed: number;
  dryRun: boolean;
  results: { id: string; ok: boolean; error?: string; errorKey?: string }[];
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

  it("🔴 F-296: a rehearsal answers which records would fail, with the real run's keys, and writes nothing", async () => {
    const actor = await prisma.user.create({
      data: { email: "rehearsal-actor@x.com", role: "ADMIN" },
    });
    await giveSystemRole(actor.id, "super_admin");
    const cookie = `access_token=${app.jwt.sign({ userId: actor.id })}`;
    const other = await prisma.user.create({ data: { email: "rehearsal-other@x.com" } });
    await prisma.refreshToken.create({
      data: {
        userId: other.id,
        tokenHash: "rehearsal-hash",
        expiresAt: new Date(Date.now() + 3_600_000),
      },
    });
    const selection = { action: "deactivate", ids: [actor.id, other.id] };

    const rehearsal = (
      await bulk(cookie, "users", { ...selection, dryRun: true })
    ).json() as BulkResult;

    expect(rehearsal).toMatchObject({ processed: 2, succeeded: 1, failed: 1, dryRun: true });
    expect(rehearsal.results.find((r) => r.id === actor.id)).toMatchObject({
      ok: false,
      errorKey: "user.no_self_deactivate",
    });
    expect(rehearsal.results.find((r) => r.id === other.id)).toMatchObject({ ok: true });
    // Nothing was written: the account is active, its session stands, no audit
    // row, no summary to the operators.
    expect((await prisma.user.findUniqueOrThrow({ where: { id: other.id } })).status).toBe(
      "ACTIVE",
    );
    expect(await prisma.refreshToken.count({ where: { userId: other.id, revokedAt: null } })).toBe(
      1,
    );
    expect(await prisma.auditLog.count({ where: { action: { startsWith: "bulk." } } })).toBe(0);
    expect(mockNotify.notify).not.toHaveBeenCalled();

    // The real run on the same selection gives the same answer, record by record.
    const real = (await bulk(cookie, "users", selection)).json() as BulkResult;
    expect(real).toMatchObject({ dryRun: false, succeeded: 1, failed: 1 });
    expect(real.results).toEqual(rehearsal.results);
  });

  it("🔴 F-296: every registered action's check refuses a record that does not exist", async () => {
    const { bulkActionsForResource } = await import("../../src/services/admin-bulk/registry.js");
    const { SYSTEM_VIEWER } = await import("../../src/services/authz/visibility.js");
    const { CAPABILITIES } = await import("../../src/services/authz/capabilities.js");
    const { AppError } = await import("../../src/utils/app-error.js");
    const org = await prisma.organization.findFirstOrThrow({});
    const ctx = {
      actorId: "no-such-actor",
      organizationId: org.id,
      viewer: SYSTEM_VIEWER,
      capabilities: new Set(CAPABILITIES) as never,
    };
    const params = { status: "closed", groupKey: "none", label: "none" };
    const resources = [
      "entries",
      "orders",
      "users",
      "cases",
      "media",
      "coupons",
      "ugc",
      "submissions",
      "case_documents",
    ];
    const defs = resources.flatMap((resource) => bulkActionsForResource(resource));
    expect(defs.length).toBeGreaterThanOrEqual(25);
    for (const def of defs) {
      // A check that quietly resolves would rehearse every id as a success.
      await expect(
        def.check("no-such-record", params, ctx),
        `${def.resource}:${def.action}`,
      ).rejects.toBeInstanceOf(AppError);
    }
  });

  it("dryRun on entries names the record that would fail and publishes nothing", async () => {
    const cookie = await admin(null);
    const ids = await draftEntries(2);
    const res = await bulk(cookie, "entries", {
      action: "publish",
      ids: [...ids, "does-not-exist"],
      dryRun: true,
    });
    const body = res.json() as BulkResult;
    expect(body).toMatchObject({ processed: 3, succeeded: 2, failed: 1, dryRun: true });
    expect(body.results.find((r) => r.id === "does-not-exist")).toMatchObject({ ok: false });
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

  describe("🔴 a selection of orders is never refunded in one press (#348)", () => {
    const paid = (n: string) =>
      prisma.order.create({
        data: {
          orderNumber: n,
          email: `${n}@x.com`,
          subtotalCents: 100,
          totalCents: 100,
          netCents: 82,
          vatCents: 18,
          stateKey: "paid",
          paymentStatus: "PAID",
          paidCents: 100,
        },
      });
    const states = async () =>
      (await prisma.order.findMany({ select: { stateKey: true, paymentStatus: true } })).map(
        (order) => `${order.stateKey}:${order.paymentStatus}`,
      );

    it("the refunded state is not offered, and sent anyway it is refused before any order is read", async () => {
      const cookie = await admin(null);
      const listed = await app.inject({
        method: "GET",
        url: "/admin/bulk/orders/actions",
        headers: { cookie },
      });
      const advance = (
        listed.json().actions as { action: string; params: { values: string[] }[] }[]
      ).find((action) => action.action === "advance")!;
      expect(advance.params[0]!.values).toContain("shipped");
      expect(advance.params[0]!.values).not.toContain("refunded");
      // Only what an operator may pick (#349): a payment settles an order, and a
      // draft is finalised at the order desk.
      expect(advance.params[0]!.values).toEqual([
        "handed_to_courier",
        "shipped",
        "out_for_delivery",
        "delivered",
        "cancelled",
      ]);
      // It follows the workflow: an owner who lets staff pick "paid" is offered it.
      await prisma.orderTransition.updateMany({
        where: { toKey: "paid" },
        data: { allowAdmin: true },
      });
      await bustWorkflowCache();
      const again = await app.inject({
        method: "GET",
        url: "/admin/bulk/orders/actions",
        headers: { cookie },
      });
      expect(again.body).toContain('"paid"');

      const ids = [(await paid("ORD-R1")).id, (await paid("ORD-R2")).id];
      for (const dryRun of [true, false]) {
        const res = await bulk(cookie, "orders", {
          action: "advance",
          ids,
          params: { status: "refunded" },
          dryRun,
        });
        expect(res.statusCode, res.body).toBe(400);
        expect(res.json().error.key).toBe("order.refund_one_at_a_time");
      }
      expect(await states()).toEqual(["paid:PAID", "paid:PAID"]);
    });

    it("nor by a move of the shop's own that gives the money back", async () => {
      const cookie = await admin(null);
      await prisma.orderState.create({
        data: { key: "goodwill", name: "Goodwill", category: "COMPLETED", sortOrder: 90 },
      });
      await prisma.orderTransition.create({
        data: {
          key: "goodwill",
          label: "Goodwill",
          fromKey: "paid",
          toKey: "goodwill",
          preEffectKeys: ["pre.refund_payment"],
          effectKeys: ["effect.mark_refunded"],
          sortOrder: 90,
        },
      });
      await bustWorkflowCache();
      const { id } = await paid("ORD-R3");
      for (const dryRun of [true, false]) {
        const res = await bulk(cookie, "orders", {
          action: "advance",
          ids: [id],
          params: { status: "goodwill" },
          dryRun,
        });
        expect(res.json() as BulkResult, res.body).toMatchObject({ succeeded: 0, failed: 1 });
        expect(res.body).toContain("order.refund_one_at_a_time");
      }
      expect(await states()).toEqual(["paid:PAID"]);
    });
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
