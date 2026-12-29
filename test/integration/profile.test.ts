import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { setFeature } = await import("../helpers/features.js");
const { asCookieUser } = await import("../helpers/step-up.js");

describe("profile routes", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();
    // A phone change sends its code by SMS, which is off until it is turned on.
    await setFeature("sms_notifications", true);
    vi.clearAllMocks();
  });

  async function authFor(email: string) {
    const user = await prisma.user.create({ data: { email, firstName: "Sofia" } });
    return { user, token: app.jwt.sign({ userId: user.id }) };
  }

  it("requires authentication", async () => {
    expect((await app.inject({ method: "GET", url: "/me/profile" })).statusCode).toBe(401);
    expect(
      (await app.inject({ method: "PATCH", url: "/me/profile", payload: {} })).statusCode,
    ).toBe(401);
  });

  it("returns the authenticated user's profile", async () => {
    const { token } = await authFor("vip@example.com");
    const res = await app.inject({
      method: "GET",
      url: "/me/profile",
      headers: { cookie: `access_token=${token}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().profile).toMatchObject({ email: "vip@example.com", firstName: "Sofia" });
  });

  it("updates editable fields — and REQUESTS a phone rather than writing it (#1086)", async () => {
    // A phone change needs an SMS gateway that reaches the number, or it is
    // refused up front — so the row the refusal would otherwise test is here.
    await prisma.notificationChannel.create({
      data: { name: "sms", type: "SMS_TWILIO", isActive: true, config: {} },
    });
    const { token } = await authFor("vip@example.com");
    const res = await app.inject({
      method: "PATCH",
      url: "/me/profile",
      headers: await asCookieUser(app, `access_token=${token}`),
      // `preferredLocale` must be an ENABLED locale (M27 T27.10); en+fa are seeded.
      payload: {
        firstName: "Sofia",
        lastName: "Rossi",
        phone: "+393401234567",
        preferredLocale: "fa",
      },
    });

    expect(res.statusCode).toBe(200);
    // The rest of the edit applies in the same request; the sign-in identifier
    // waits for the code sent to it. `phone` is the number that signs in NOW.
    expect(res.json().profile).toMatchObject({
      lastName: "Rossi",
      phone: null,
      pendingPhone: "+393401234567",
      preferredLocale: "fa",
    });
  });

  it("rejects a disabled/unknown preferredLocale with 422", async () => {
    const { token } = await authFor("vip@example.com");
    const res = await app.inject({
      method: "PATCH",
      url: "/me/profile",
      headers: { cookie: `access_token=${token}` },
      payload: { preferredLocale: "it" }, // valid shape, but not an enabled locale
    });
    expect(res.statusCode).toBe(422);
  });

  it("exposes preferredLocale + effectiveLocale + direction, negotiating ?locale", async () => {
    const { token } = await authFor("vip@example.com");
    const res = await app.inject({
      method: "GET",
      url: "/me/profile?locale=fa",
      headers: { cookie: `access_token=${token}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().profile).toMatchObject({ effectiveLocale: "fa", direction: "rtl" });
    expect(res.headers["content-language"]).toBe("fa");
  });

  it("refuses an attempt to change the email (immutable)", async () => {
    const { user, token } = await authFor("vip@example.com");
    const res = await app.inject({
      method: "PATCH",
      url: "/me/profile",
      headers: { cookie: `access_token=${token}` },
      payload: { email: "new@example.com", firstName: "Changed" },
    });

    // Until BUG-API-01 the unknown `email` was stripped and this returned 200,
    // so a customer trying to change their address was told it worked. This is
    // the textbook mass-assignment shape (OWASP API6) and it is now refused.
    expect(res.statusCode).toBe(400);
    expect(res.json().error.details.fields).toHaveProperty("email");
    const reloaded = await prisma.user.findUnique({ where: { id: user.id } });
    expect(reloaded?.email).toBe("vip@example.com");
    expect(reloaded?.firstName).not.toBe("Changed");
  });

  it("rejects a non-E.164 phone", async () => {
    const { token } = await authFor("vip@example.com");
    const res = await app.inject({
      method: "PATCH",
      url: "/me/profile",
      headers: { cookie: `access_token=${token}` },
      payload: { phone: "0340 123 4567" },
    });
    expect(res.statusCode).toBe(400);
  });

  it("🔴 F-066: what operators note in a field of their own is not in the person's profile", async () => {
    const { user, token } = await authFor("noted@example.com");
    const field = (key: string, surfaces: string[], isActive = true) =>
      prisma.profileFieldDefinition.create({
        data: { key, label: key, type: "text", surfaces, isActive },
      });
    await field("risk_note", ["operator"]);
    await field("old_note", ["operator"], false);
    await field("job", ["profile"]);
    await field("both", ["profile", "operator"]);
    await field("anywhere", []);
    const own = { job: "a", both: "b", anywhere: "c", undeclared: "d" };
    const stored = { ...own, risk_note: "watch", old_note: "watched" };
    await prisma.user.update({ where: { id: user.id }, data: { metadata: stored } });

    const headers = { cookie: `access_token=${token}` };
    const read = await app.inject({ method: "GET", url: "/me/profile", headers });
    expect(read.json().profile.metadata).toEqual(own);
    // Saved back whole, as a form does: the notes are neither answered nor lost.
    const saved = await app.inject({
      method: "PATCH",
      url: "/me/profile",
      headers,
      payload: { metadata: { ...own, job: "z" } },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json().profile.metadata).toEqual({ ...own, job: "z" });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).metadata).toEqual({
      ...stored,
      job: "z",
    });
  });

  it("shallow-merges metadata across updates", async () => {
    const { token } = await authFor("vip@example.com");
    const headers = { cookie: `access_token=${token}` };

    await app.inject({
      method: "PATCH",
      url: "/me/profile",
      headers,
      payload: { metadata: { gender: "female" } },
    });
    const res = await app.inject({
      method: "PATCH",
      url: "/me/profile",
      headers,
      payload: { metadata: { birthdate: "1990-05-01" } },
    });

    expect(res.json().profile.metadata).toEqual({ gender: "female", birthdate: "1990-05-01" });
  });

  it("answers a phone number another account holds exactly as a free one (#870, #1086)", async () => {
    // 🔴 This test used to assert a 400 "already in use" — which is the
    // enumeration oracle #870 could only meter. The two-phase change closed it:
    // the number is held PENDING and the code is simply never sent, so the
    // change expires the way a typo would. The owner's number is untouched.
    await prisma.notificationChannel.create({
      data: { name: "sms", type: "SMS_TWILIO", isActive: true, config: {} },
    });
    const owner = await prisma.user.create({
      data: { email: "other@example.com", phone: "+393401234567" },
    });
    const { token } = await authFor("vip@example.com");

    const res = await app.inject({
      method: "PATCH",
      url: "/me/profile",
      headers: await asCookieUser(app, `access_token=${token}`),
      payload: { phone: "+393401234567" },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().profile).toMatchObject({ phone: null, pendingPhone: "+393401234567" });
    const unchanged = await prisma.user.findUniqueOrThrow({ where: { id: owner.id } });
    expect(unchanged.phone).toBe("+393401234567");
  });
});
