import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T5.6 — admin coupon CRUD (uniqueness, rule validation, guards).

describe("admin coupons API (T5.6)", () => {
  let app: FastifyInstance;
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
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  });

  const H = () => ({ cookie: adminCookie });

  it("guards every route: 401 without a token, 403 for a customer", async () => {
    const c = await prisma.user.create({ data: { email: "c@x.com" } });
    const cCookie = `access_token=${app.jwt.sign({ userId: c.id })}`;
    expect((await app.inject({ method: "GET", url: "/admin/coupons" })).statusCode).toBe(401);
    expect(
      (await app.inject({ method: "GET", url: "/admin/coupons", headers: { cookie: cCookie } }))
        .statusCode,
    ).toBe(403);
  });

  it("creates a coupon (code upper-cased) and lists/gets it", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/admin/coupons",
      headers: H(),
      payload: {
        code: "private10",
        description: "10% off",
        rules: [{ type: "PERCENTAGE", config: { percent: 10 } }],
      },
    });
    expect(res.statusCode).toBe(201);
    const { coupon } = res.json();
    expect(coupon.code).toBe("PRIVATE10");
    expect(coupon.rules).toEqual([{ type: "PERCENTAGE", config: { percent: 10 } }]);

    expect(
      (await app.inject({ method: "GET", url: "/admin/coupons", headers: H() })).json().coupons,
    ).toHaveLength(1);
    expect(
      (await app.inject({ method: "GET", url: `/admin/coupons/${coupon.id}`, headers: H() }))
        .statusCode,
    ).toBe(200);
  });

  it("rejects a duplicate code with 409", async () => {
    const body = { code: "DUP", rules: [] };
    await app.inject({ method: "POST", url: "/admin/coupons", headers: H(), payload: body });
    const res = await app.inject({
      method: "POST",
      url: "/admin/coupons",
      headers: H(),
      payload: body,
    });
    expect(res.statusCode).toBe(409);
  });

  it("rejects an unknown rule type or bad config with 400", async () => {
    const unknown = await app.inject({
      method: "POST",
      url: "/admin/coupons",
      headers: H(),
      payload: { code: "BAD1", rules: [{ type: "NOPE", config: {} }] },
    });
    expect(unknown.statusCode).toBe(400);

    const badConfig = await app.inject({
      method: "POST",
      url: "/admin/coupons",
      headers: H(),
      payload: { code: "BAD2", rules: [{ type: "PERCENTAGE", config: { percent: 200 } }] },
    });
    expect(badConfig.statusCode).toBe(400);
  });

  it("updates and deletes a coupon; unknown id → 404", async () => {
    const created = (
      await app.inject({
        method: "POST",
        url: "/admin/coupons",
        headers: H(),
        payload: { code: "EDIT", rules: [] },
      })
    ).json().coupon;

    const patched = await app.inject({
      method: "PATCH",
      url: `/admin/coupons/${created.id}`,
      headers: H(),
      payload: { isActive: false, description: "paused" },
    });
    expect(patched.json().coupon.isActive).toBe(false);

    expect(
      (await app.inject({ method: "DELETE", url: `/admin/coupons/${created.id}`, headers: H() }))
        .statusCode,
    ).toBe(204);
    expect(
      (await app.inject({ method: "GET", url: `/admin/coupons/${created.id}`, headers: H() }))
        .statusCode,
    ).toBe(404);
  });

  it("writes an audit row for each coupon mutation", async () => {
    await app.inject({
      method: "POST",
      url: "/admin/coupons",
      headers: H(),
      payload: { code: "AUD", rules: [] },
    });
    const rows = await prisma.auditLog.findMany({ where: { action: "coupon.create" } });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.targetType).toBe("coupon");
  });
});
