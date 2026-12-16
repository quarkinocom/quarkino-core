import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { shippingFixture } = await import("../fixtures/shipping.js");

// T6.2 — admin shipping CRUD + the public offers endpoint.

describe("shipping API (T6.2)", () => {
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
    await prisma.country.createMany({
      data: [
        { code: "IT", name: "Italy", isEu: true },
        { code: "US", name: "United States", isEu: false },
      ],
    });
    await shippingFixture();
  });

  const H = () => ({ cookie: adminCookie });

  // --- public offers ---------------------------------------------------------

  it("resolves offers for a destination (EU free, RoW charged, pickup always)", async () => {
    const it = await app.inject({ method: "GET", url: "/shipping/offers?country=IT" });
    expect(it.statusCode).toBe(200);
    expect(it.headers["cache-control"]).toContain("max-age");
    expect(it.json().offers.every((o: { amountMinor: number }) => o.amountMinor === 0)).toBe(true);
    expect(it.json().pickup).toHaveLength(1);

    const us = await app.inject({ method: "GET", url: "/shipping/offers?country=US" });
    expect(us.json().offers.some((o: { amountMinor: number }) => o.amountMinor > 0)).toBe(true);
  });

  it("rejects a malformed country query with 400", async () => {
    expect(
      (await app.inject({ method: "GET", url: "/shipping/offers?country=ITALY" })).statusCode,
    ).toBe(400);
    expect((await app.inject({ method: "GET", url: "/shipping/offers" })).statusCode).toBe(400);
  });

  // --- admin guards ----------------------------------------------------------

  it("guards admin CRUD: 401 without a token, 403 for a customer", async () => {
    const c = await prisma.user.create({ data: { email: "c@x.com" } });
    const cCookie = `access_token=${app.jwt.sign({ userId: c.id })}`;
    expect((await app.inject({ method: "GET", url: "/admin/shipping/zones" })).statusCode).toBe(
      401,
    );
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/admin/shipping/zones",
          headers: { cookie: cCookie },
        })
      ).statusCode,
    ).toBe(403);
  });

  // --- CRUD ------------------------------------------------------------------

  it("creates a zone, method, and rate; a duplicate (method,zone) rate → 409", async () => {
    const zone = (
      await app.inject({
        method: "POST",
        url: "/admin/shipping/zones",
        headers: H(),
        payload: { name: "Gulf", countryCodes: ["ae", "sa"] },
      })
    ).json().zone;
    expect(zone.countryCodes).toEqual(["AE", "SA"]); // upper-cased

    const method = (
      await app.inject({
        method: "POST",
        url: "/admin/shipping/methods",
        headers: H(),
        payload: { key: "gulf_express", title: "Gulf Express", deliveryType: "HOME_DELIVERY" },
      })
    ).json().method;

    const rate = await app.inject({
      method: "POST",
      url: "/admin/shipping/rates",
      headers: H(),
      payload: { methodId: method.id, zoneId: zone.id, amountMinor: 5000 },
    });
    expect(rate.statusCode).toBe(201);

    // A second rate for the same (method, zone) → 409.
    const dup = await app.inject({
      method: "POST",
      url: "/admin/shipping/rates",
      headers: H(),
      payload: { methodId: method.id, zoneId: zone.id, amountMinor: 6000 },
    });
    expect(dup.statusCode).toBe(409);
  });

  it("rejects a negative price (400) and a rate for a missing method/zone (404)", async () => {
    const bad = await app.inject({
      method: "POST",
      url: "/admin/shipping/rates",
      headers: H(),
      payload: { methodId: "m", zoneId: "z", amountMinor: -1 },
    });
    expect(bad.statusCode).toBe(400);

    const missing = await app.inject({
      method: "POST",
      url: "/admin/shipping/rates",
      headers: H(),
      payload: { methodId: "nope", zoneId: "nope", amountMinor: 100 },
    });
    expect(missing.statusCode).toBe(404);
  });

  it("updates + deletes a method; unknown id → 404; audited", async () => {
    const method = (
      await app.inject({
        method: "POST",
        url: "/admin/shipping/methods",
        headers: H(),
        payload: { key: "temp", title: "Temp" },
      })
    ).json().method;

    const patched = await app.inject({
      method: "PATCH",
      url: `/admin/shipping/methods/${method.id}`,
      headers: H(),
      payload: { enabled: false },
    });
    expect(patched.json().method.enabled).toBe(false);

    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/admin/shipping/methods/${method.id}`,
          headers: H(),
        })
      ).statusCode,
    ).toBe(204);
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: `/admin/shipping/methods/${method.id}`,
          headers: H(),
          payload: { enabled: true },
        })
      ).statusCode,
    ).toBe(404);

    const audits = await prisma.auditLog.findMany({ where: { targetType: "shipping" } });
    expect(audits.length).toBeGreaterThanOrEqual(3); // create + update + delete
  });
});
