import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

/**
 * M27 T27.10 — the two locale identities (`preferredLocale` = site language,
 * `panelLocale` = admin panel language), their validation on write, the
 * negotiation precedence (panel wins on `/admin/*`), and capture-at-signup.
 */
const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

describe("user + admin locale identities (M27 T27.10)", () => {
  let app: FastifyInstance;
  const cookie = (userId: string) => `access_token=${app.jwt.sign({ userId })}`;

  async function makeAdmin(fields: { locale?: string; panelLocale?: string | null } = {}) {
    const u = await prisma.user.create({
      data: {
        email: `a-${Math.random().toString(36).slice(2)}@x.com`,
        role: "ADMIN",
        emailVerifiedAt: new Date(),
        ...(fields.locale ? { locale: fields.locale } : {}),
        ...(fields.panelLocale !== undefined ? { panelLocale: fields.panelLocale } : {}),
      },
    });
    await giveSystemRole(u.id, "super_admin");
    return { id: u.id, cookie: cookie(u.id) };
  }

  async function makeCustomer() {
    const u = await prisma.user.create({
      data: {
        email: `c-${Math.random().toString(36).slice(2)}@x.com`,
        emailVerifiedAt: new Date(),
      },
    });
    return cookie(u.id);
  }

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  it("panelLocale wins over preferredLocale on /admin/auth/me (AC2, AC4)", async () => {
    const { cookie: c } = await makeAdmin({ locale: "en", panelLocale: "fa" });
    const res = await app.inject({ method: "GET", url: "/admin/auth/me", headers: { cookie: c } });
    expect(res.statusCode).toBe(200);
    expect(res.json().admin).toMatchObject({
      preferredLocale: "en",
      panelLocale: "fa",
      effectiveLocale: "fa",
      direction: "rtl",
    });
    expect(res.headers["content-language"]).toBe("fa");
  });

  it("panelLocale=null follows preferredLocale (AC2, AC7)", async () => {
    const { cookie: c } = await makeAdmin({ locale: "fa", panelLocale: null });
    const res = await app.inject({ method: "GET", url: "/admin/auth/me", headers: { cookie: c } });
    expect(res.json().admin).toMatchObject({ panelLocale: null, effectiveLocale: "fa" });
  });

  it("an explicit ?locale still overrides the panel language", async () => {
    const { cookie: c } = await makeAdmin({ locale: "en", panelLocale: "fa" });
    const res = await app.inject({
      method: "GET",
      url: "/admin/auth/me?locale=en",
      headers: { cookie: c },
    });
    expect(res.json().admin.effectiveLocale).toBe("en");
    expect(res.headers["content-language"]).toBe("en");
  });

  it("sets panelLocale via PATCH /admin/auth/me; rejects a disabled code (AC5)", async () => {
    const { id, cookie: c } = await makeAdmin({ locale: "en" });

    const bad = await app.inject({
      method: "PATCH",
      url: "/admin/auth/me",
      headers: { cookie: c },
      payload: { panelLocale: "it" }, // valid shape but not enabled
    });
    expect(bad.statusCode).toBe(422);
    expect((await prisma.user.findUnique({ where: { id } }))?.panelLocale).toBeNull();

    const ok = await app.inject({
      method: "PATCH",
      url: "/admin/auth/me",
      headers: { cookie: c },
      payload: { panelLocale: "fa" },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().admin).toMatchObject({ panelLocale: "fa", effectiveLocale: "fa" });
    expect((await prisma.user.findUnique({ where: { id } }))?.panelLocale).toBe("fa");

    const cleared = await app.inject({
      method: "PATCH",
      url: "/admin/auth/me",
      headers: { cookie: c },
      payload: { panelLocale: null },
    });
    expect(cleared.json().admin.panelLocale).toBeNull();
    expect((await prisma.user.findUnique({ where: { id } }))?.panelLocale).toBeNull();
  });

  it("a customer's panelLocale is meaningless — refused, never persisted (AC6)", async () => {
    const c = await makeCustomer();
    const res = await app.inject({
      method: "PATCH",
      url: "/me/profile",
      headers: { cookie: c },
      // panelLocale is not a customer field; the schema does not declare it.
      payload: { firstName: "Ok", panelLocale: "fa" },
    });
    // Until BUG-API-01 this returned 200 with `panelLocale` stripped, so the
    // caller was told a meaningless field had been accepted.
    expect(res.statusCode).toBe(400);
    expect(res.json().error.details.fields).toHaveProperty("panelLocale");
    // Nothing was written — neither the field that does not exist for a
    // customer, nor the legal `firstName` that travelled with it.
    expect(await prisma.user.findFirst({ where: { firstName: "Ok" } })).toBeNull();
  });

  it("captures the negotiated locale as a new OTP user's preferredLocale (AC3)", async () => {
    const email = `signup-${Math.random().toString(36).slice(2)}@x.com`;
    const address = "203.0.113.7";
    await app.inject({
      method: "POST",
      url: "/auth/otp/request",
      payload: { email },
      headers: { "accept-language": "fa" },
      remoteAddress: address,
    });
    const code = (
      mockNotify.notify.mock.calls.filter((call) => call[0] === "auth.otp_code").at(-1)?.[1] as {
        code?: string;
      }
    )?.code;
    const res = await app.inject({
      method: "POST",
      url: "/auth/otp/verify",
      payload: { email, code },
      headers: { "accept-language": "fa" },
      remoteAddress: address,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().isNewUser).toBe(true);
    const user = await prisma.user.findUnique({ where: { email } });
    expect(user?.locale).toBe("fa");
  });
});
