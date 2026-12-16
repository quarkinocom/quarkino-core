import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
  transactionalEmailQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { hashPassword } = await import("../../src/utils/password.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");
const { generateTotp, generateTotpSecret } = await import("../../src/lib/security/totp.js");
const { generateRecoveryCodes } = await import("../../src/lib/security/recovery-codes.js");

// T20.7 — two-step login for both first factors (admin password + customer OTP),
// the /auth/2fa redemption, and the challenge-can't-be-a-session guard.

describe("M20 T20.7 — two-step login", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  const PASSWORD = "correct horse battery staple";
  let ipCounter = 0;
  const ip = () => `198.51.100.${(ipCounter += 1)}`;
  const cookieOf = (res: Awaited<ReturnType<typeof app.inject>>, name: string) =>
    res.cookies.find((c) => c.name === name)?.value;
  const lastOtpCode = (): string | undefined => {
    const calls = mockNotify.notify.mock.calls.filter((c) => c[0] === "auth.otp_code");
    return (calls.at(-1)?.[1] as { code?: string } | undefined)?.code;
  };

  async function makeAdmin(email: string, twoFactorSecret?: string) {
    const __u = await prisma.user.create({
      data: {
        email,
        role: "ADMIN",
        passwordHash: await hashPassword(PASSWORD),
        ...(twoFactorSecret
          ? { twoFactorSecret: encryptSecret(twoFactorSecret), twoFactorEnabledAt: new Date() }
          : {}),
      },
    });
    await giveSystemRole(__u.id, "super_admin");
    return __u;
  }

  const adminLogin = (email: string, address: string, password = PASSWORD) =>
    app.inject({
      method: "POST",
      url: "/admin/auth/login",
      headers: { "x-forwarded-for": address },
      remoteAddress: address,
      payload: { email, password },
    });

  const twoFa = (challengeToken: string, code: string, address: string) =>
    app.inject({
      method: "POST",
      url: "/auth/2fa",
      headers: { "x-forwarded-for": address },
      remoteAddress: address,
      payload: { challengeToken, code },
    });

  it("a non-2FA admin logs in in one step (unchanged)", async () => {
    await makeAdmin("plain@x.com");
    const res = await adminLogin("plain@x.com", ip());
    expect(res.statusCode).toBe(200);
    expect(res.json().admin.email).toBe("plain@x.com");
    expect(cookieOf(res, "access_token")).toBeTruthy();
    expect(res.json().twoFactorRequired).toBeUndefined();
  });

  it("a 2FA admin gets a challenge (no cookie), then completes at /auth/2fa", async () => {
    const secret = generateTotpSecret();
    await makeAdmin("2fa@x.com", secret);
    const address = ip();

    const first = await adminLogin("2fa@x.com", address);
    expect(first.statusCode).toBe(200);
    expect(first.json().twoFactorRequired).toBe(true);
    expect(typeof first.json().challengeToken).toBe("string");
    expect(cookieOf(first, "access_token")).toBeFalsy(); // no session yet

    const done = await twoFa(first.json().challengeToken, generateTotp(secret), ip());
    expect(done.statusCode).toBe(200);
    expect(done.json()).toEqual({ authenticated: true });
    const session = cookieOf(done, "access_token");
    expect(session).toBeTruthy();

    // the session works on the admin surface
    const me = await app.inject({
      method: "GET",
      url: "/admin/auth/me",
      headers: { cookie: `access_token=${session}` },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().admin.email).toBe("2fa@x.com");

    // one success attempt recorded, method=totp
    const rows = await prisma.loginAttempt.findMany({
      where: { email: "2fa@x.com", success: true },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.method).toBe("totp");
  });

  it("a wrong or expired code is a generic 401 + records twofa_failed", async () => {
    const secret = generateTotpSecret();
    const admin = await makeAdmin("bad@x.com", secret);
    const challenge = app.jwt.sign({ userId: admin.id, purpose: "2fa", ctx: "admin" });

    const wrong = await twoFa(challenge, "000000", ip());
    expect(wrong.statusCode).toBe(401);
    const failed = await prisma.loginAttempt.findMany({
      where: { email: "bad@x.com", failureReason: "twofa_failed" },
    });
    expect(failed.length).toBeGreaterThanOrEqual(1);

    // an expired challenge is rejected
    const expired = app.jwt.sign(
      { userId: admin.id, purpose: "2fa", ctx: "admin" },
      { expiresIn: "-1s" },
    );
    expect((await twoFa(expired, generateTotp(secret), ip())).statusCode).toBe(401);
  });

  it("a recovery code logs in, is single-use, and alerts the owner", async () => {
    const secret = generateTotpSecret();
    const admin = await makeAdmin("rec@x.com", secret);
    const { plain, hashes } = generateRecoveryCodes();
    await prisma.recoveryCode.createMany({
      data: hashes.map((codeHash) => ({ userId: admin.id, codeHash })),
    });

    const challenge = app.jwt.sign({ userId: admin.id, purpose: "2fa", ctx: "admin" });
    const ok = await twoFa(challenge, plain[0]!, ip());
    expect(ok.statusCode).toBe(200);
    expect(cookieOf(ok, "access_token")).toBeTruthy();
    expect(mockNotify.notify.mock.calls.some((c) => c[0] === "auth.recovery_code_used")).toBe(true);

    // reuse of the same recovery code fails
    const challenge2 = app.jwt.sign({ userId: admin.id, purpose: "2fa", ctx: "admin" });
    expect((await twoFa(challenge2, plain[0]!, ip())).statusCode).toBe(401);
  });

  it("the same TOTP step can't be replayed after a success", async () => {
    const secret = generateTotpSecret();
    const admin = await makeAdmin("replay@x.com", secret);
    const code = generateTotp(secret);

    const first = app.jwt.sign({ userId: admin.id, purpose: "2fa", ctx: "admin" });
    expect((await twoFa(first, code, ip())).statusCode).toBe(200);
    const second = app.jwt.sign({ userId: admin.id, purpose: "2fa", ctx: "admin" });
    expect((await twoFa(second, code, ip())).statusCode).toBe(401);
  });

  it("a challenge token can never act as an access token", async () => {
    const admin = await makeAdmin("guard@x.com", generateTotpSecret());
    const challenge = app.jwt.sign({ userId: admin.id, purpose: "2fa", ctx: "admin" });

    const asAdmin = await app.inject({
      method: "GET",
      url: "/admin/auth/me",
      headers: { cookie: `access_token=${challenge}` },
    });
    expect(asAdmin.statusCode).toBe(401);

    const asUser = await app.inject({
      method: "GET",
      url: "/me/profile",
      headers: { cookie: `access_token=${challenge}` },
    });
    expect(asUser.statusCode).toBe(401);
  });

  it("a 2FA customer gets a challenge after OTP and completes at /auth/2fa", async () => {
    const secret = generateTotpSecret();
    const user = await prisma.user.create({
      data: {
        email: "vip@x.com",
        twoFactorSecret: encryptSecret(secret),
        twoFactorEnabledAt: new Date(),
      },
    });
    const address = ip();

    await app.inject({
      method: "POST",
      url: "/auth/otp/request",
      headers: { "x-forwarded-for": address },
      remoteAddress: address,
      payload: { email: "vip@x.com" },
    });
    const first = await app.inject({
      method: "POST",
      url: "/auth/otp/verify",
      headers: { "x-forwarded-for": address },
      remoteAddress: address,
      payload: { email: "vip@x.com", code: lastOtpCode() },
    });
    expect(first.statusCode).toBe(200);
    expect(first.json().twoFactorRequired).toBe(true);
    expect(cookieOf(first, "access_token")).toBeFalsy();

    const done = await twoFa(first.json().challengeToken, generateTotp(secret), ip());
    expect(done.statusCode).toBe(200);
    const session = cookieOf(done, "access_token");
    expect(session).toBeTruthy();

    const me = await app.inject({
      method: "GET",
      url: "/me/profile",
      headers: { cookie: `access_token=${session}` },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().profile.email).toBe("vip@x.com");
    // the completing attempt was recorded with context=customer
    const rows = await prisma.loginAttempt.findMany({
      where: { userId: user.id, success: true, context: "customer" },
    });
    expect(rows).toHaveLength(1);
  });
});
