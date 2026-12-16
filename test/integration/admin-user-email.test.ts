import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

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
const { hashOpaqueToken } = await import("../../src/utils/crypto.js");

// T4.13 — admin creates users (welcome + optional verify) and changes a user's
// email with re-verification; the public verify-email link confirms ownership.

describe("admin user email + creation (T4.13)", () => {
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
  const addCalls = () => mockNotify.notify.mock.calls;
  const eventsSent = () => addCalls().map((c) => c[0]);

  // --- create -------------------------------------------------------------

  it("guards create: 401 without a token, 403 for a customer", async () => {
    const customer = await prisma.user.create({ data: { email: "c@x.com" } });
    const cCookie = `access_token=${app.jwt.sign({ userId: customer.id })}`;
    expect(
      (await app.inject({ method: "POST", url: "/admin/users", payload: { email: "n@x.com" } }))
        .statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/admin/users",
          headers: { cookie: cCookie },
          payload: { email: "n@x.com" },
        })
      ).statusCode,
    ).toBe(403);
  });

  it("creates an unverified user: welcome + verification email, email left unverified", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/admin/users",
      headers: H(),
      payload: { email: "New@Example.com", firstName: "Nadia" },
    });

    expect(res.statusCode).toBe(201);
    const { user } = res.json();
    expect(user.email).toBe("new@example.com"); // normalized
    expect(user.emailVerifiedAt).toBeNull();

    const row = await prisma.user.findUnique({ where: { id: user.id } });
    expect(row?.emailVerifiedAt).toBeNull();
    expect(row?.emailVerificationTokenHash).toBeTruthy();

    expect(eventsSent()).toEqual(
      expect.arrayContaining(["account.welcome", "account.email_verify"]),
    );
  });

  it("creates a pre-verified user (admin ticked verified): welcome only, no verify email", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/admin/users",
      headers: H(),
      payload: { email: "trusted@example.com", emailVerified: true },
    });

    expect(res.statusCode).toBe(201);
    const row = await prisma.user.findUnique({ where: { id: res.json().user.id } });
    expect(row?.emailVerifiedAt).not.toBeNull();
    expect(row?.emailVerificationTokenHash).toBeNull();

    expect(eventsSent()).toContain("account.welcome");
    expect(eventsSent()).not.toContain("account.email_verify");
  });

  it("rejects a duplicate email on create with 409", async () => {
    await prisma.user.create({ data: { email: "dupe@example.com" } });
    const res = await app.inject({
      method: "POST",
      url: "/admin/users",
      headers: H(),
      payload: { email: "dupe@example.com" },
    });
    expect(res.statusCode).toBe(409);
  });

  it("rejects a malformed email on create with 400", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/admin/users",
      headers: H(),
      payload: { email: "not-an-email" },
    });
    expect(res.statusCode).toBe(400);
  });

  // --- change email -------------------------------------------------------

  it("changes email unverified: nulls verification, enqueues a verify email to the new address", async () => {
    const u = await prisma.user.create({
      data: { email: "old@example.com", emailVerifiedAt: new Date() },
    });

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/users/${u.id}/email`,
      headers: H(),
      payload: { email: "fixed@example.com" },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().user.email).toBe("fixed@example.com");

    const row = await prisma.user.findUnique({ where: { id: u.id } });
    expect(row?.emailVerifiedAt).toBeNull();
    expect(row?.emailVerificationTokenHash).toBeTruthy();

    const verify = addCalls().find((c) => c[0] === "account.email_verify");
    expect((verify?.[2] as { user: string }).user).toBe("fixed@example.com");
  });

  it("changes email marked verified: stamps verified, sends no email", async () => {
    const u = await prisma.user.create({ data: { email: "old2@example.com" } });

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/users/${u.id}/email`,
      headers: H(),
      payload: { email: "corrected@example.com", markVerified: true },
    });

    expect(res.statusCode).toBe(200);
    const row = await prisma.user.findUnique({ where: { id: u.id } });
    expect(row?.email).toBe("corrected@example.com");
    expect(row?.emailVerifiedAt).not.toBeNull();
    expect(row?.emailVerificationTokenHash).toBeNull();
    // "Sends no email" means no VERIFICATION mail — the operator vouched, so
    // there is nothing to prove. #816 added a different message, to the OLD
    // address, and the vouched path is exactly the one that must not skip it:
    // it is the path somebody taking an account over would use.
    const events = mockNotify.notify.mock.calls.map((c: unknown[]) => c[0]);
    expect(events).not.toContain("account.email_verify");
    expect(events).toEqual(["account.email_changed_by_support"]);
  });

  it("rejects an email change that collides with another account (409)", async () => {
    await prisma.user.create({ data: { email: "taken@example.com" } });
    const u = await prisma.user.create({ data: { email: "mine@example.com" } });

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/users/${u.id}/email`,
      headers: H(),
      payload: { email: "taken@example.com" },
    });
    expect(res.statusCode).toBe(409);
  });

  it("returns 404 changing email for an unknown user", async () => {
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/users/ckunknown0000000000000000/email`,
      headers: H(),
      payload: { email: "whatever@example.com" },
    });
    expect(res.statusCode).toBe(404);
  });

  // --- public verify link -------------------------------------------------

  it("verifies the email via the link and burns the single-use token", async () => {
    const u = await prisma.user.create({ data: { email: "verify@example.com" } });
    // Issue a change to mint a real token, then pull the raw token from the URL.
    await app.inject({
      method: "PATCH",
      url: `/admin/users/${u.id}/email`,
      headers: H(),
      payload: { email: "verify2@example.com" },
    });
    const verify = addCalls().find((c) => c[0] === "account.email_verify");
    const verifyUrl = (verify?.[1] as { verifyUrl: string }).verifyUrl;
    const token = verifyUrl.split("/verify-email/")[1];

    const res = await app.inject({ method: "GET", url: `/auth/verify-email/${token}` });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toContain("status=verified");

    const row = await prisma.user.findUnique({ where: { id: u.id } });
    expect(row?.emailVerifiedAt).not.toBeNull();
    expect(row?.emailVerificationTokenHash).toBeNull();

    // Replaying the burned link → invalid.
    const replay = await app.inject({ method: "GET", url: `/auth/verify-email/${token}` });
    expect(replay.headers.location).toContain("status=invalid");
  });

  it("redirects to status=invalid for an unknown token", async () => {
    const res = await app.inject({ method: "GET", url: `/auth/verify-email/nope` });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toContain("status=invalid");
  });

  it("redirects to status=expired for an expired token", async () => {
    const u = await prisma.user.create({
      data: {
        email: "stale@example.com",
        emailVerificationTokenHash: hashOpaqueToken("rawstale"),
        emailVerificationExpiresAt: new Date(Date.now() - 1000),
      },
    });
    const res = await app.inject({ method: "GET", url: `/auth/verify-email/rawstale` });
    expect(res.headers.location).toContain("status=expired");
    const row = await prisma.user.findUnique({ where: { id: u.id } });
    expect(row?.emailVerifiedAt).toBeNull(); // not verified on expiry
  });
});
