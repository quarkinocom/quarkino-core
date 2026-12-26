import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const mockGoogle = vi.hoisted(() => ({ verifyGoogleIdToken: vi.fn() }));
vi.mock("../../src/lib/google/verify-id-token.js", () => mockGoogle);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { OTP_REQUEST_MAX_PER_WINDOW } = await import("../../src/config/constants.js");
const { UnauthorizedError } = await import("../../src/utils/app-error.js");

describe("auth routes", () => {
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
    vi.clearAllMocks();
  });

  // Unique IP per request keeps the per-IP OTP rate limit from coupling tests.
  let ipCounter = 0;
  const ip = () => `10.9.0.${++ipCounter}`;

  function lastOtpCode(): string | undefined {
    const calls = mockNotify.notify.mock.calls.filter((c) => c[0] === "auth.otp_code");
    return (calls.at(-1)?.[1] as { code?: string } | undefined)?.code;
  }

  const cookie = (res: Awaited<ReturnType<typeof app.inject>>, name: string) =>
    res.cookies.find((c) => c.name === name)?.value;

  /** Full request→verify login; returns the verify response (carries cookies). */
  async function login(email: string) {
    const address = ip();
    await app.inject({
      method: "POST",
      url: "/auth/otp/request",
      payload: { email },
      remoteAddress: address,
    });
    const code = lastOtpCode();
    return app.inject({
      method: "POST",
      url: "/auth/otp/verify",
      payload: { email, code },
      remoteAddress: address,
    });
  }

  describe("OTP request", () => {
    it("returns 200 and enqueues an OTP email", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/auth/otp/request",
        payload: { email: "a@b.com" },
        remoteAddress: ip(),
      });
      expect(res.statusCode).toBe(200);
      expect(mockNotify.notify).toHaveBeenCalledWith(
        "auth.otp_code",
        expect.objectContaining({ code: expect.any(String) }),
        expect.objectContaining({ user: "a@b.com" }),
      );
    });

    it("rate-limits repeated requests from the same IP", async () => {
      const address = ip();
      for (let i = 0; i < OTP_REQUEST_MAX_PER_WINDOW; i++) {
        const r = await app.inject({
          method: "POST",
          url: "/auth/otp/request",
          payload: { email: "rl@b.com" },
          remoteAddress: address,
        });
        expect(r.statusCode).toBe(200);
      }
      const over = await app.inject({
        method: "POST",
        url: "/auth/otp/request",
        payload: { email: "rl@b.com" },
        remoteAddress: address,
      });
      expect(over.statusCode).toBe(429);
    });
  });

  describe("OTP verify / login", () => {
    it("creates the user on first verify, sets cookies, and enqueues a welcome email", async () => {
      const res = await login("new@b.com");
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ isNewUser: true, user: { email: "new@b.com" } });
      expect([cookie(res, "access_token"), cookie(res, "refresh_token")].every(Boolean)).toBe(true);

      expect(await prisma.user.count()).toBe(1);
      expect(mockNotify.notify).toHaveBeenCalledWith(
        "account.welcome",
        expect.anything(),
        expect.objectContaining({ user: "new@b.com" }),
      );
    });

    it("rejects a wrong code with 400", async () => {
      const address = ip();
      await app.inject({
        method: "POST",
        url: "/auth/otp/request",
        payload: { email: "w@b.com" },
        remoteAddress: address,
      });
      const code = lastOtpCode()!;
      const wrong = code === "000000" ? "111111" : "000000";
      const res = await app.inject({
        method: "POST",
        url: "/auth/otp/verify",
        payload: { email: "w@b.com", code: wrong },
        remoteAddress: address,
      });
      expect(res.statusCode).toBe(400);
    });

    it("rejects reusing an already-consumed code", async () => {
      const first = await login("consume@b.com");
      expect(first.statusCode).toBe(200);
      // The same email+code again: the token is consumed, so no active code.
      const address = ip();
      const res = await app.inject({
        method: "POST",
        url: "/auth/otp/verify",
        payload: { email: "consume@b.com", code: lastOtpCode() },
        remoteAddress: address,
      });
      expect(res.statusCode).toBe(400);
    });

    it("logs an existing user in without creating a duplicate or a welcome", async () => {
      await login("existing@b.com"); // first time → new user + welcome
      vi.clearAllMocks();
      const res = await login("existing@b.com");
      expect(res.json().isNewUser).toBe(false);
      expect(await prisma.user.count()).toBe(1);
      expect(mockNotify.notify).not.toHaveBeenCalledWith(
        "account.welcome",
        expect.anything(),
        expect.anything(),
      );
    });
  });

  describe("Google login", () => {
    it("creates a new user from a verified Google credential", async () => {
      mockGoogle.verifyGoogleIdToken.mockResolvedValue({
        sub: "g-1",
        email: "gina@b.com",
        givenName: "Gina",
        familyName: "Ng",
      });
      const res = await app.inject({
        method: "POST",
        url: "/auth/google",
        payload: { idToken: "tok" },
        remoteAddress: ip(),
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ isNewUser: true, user: { firstName: "Gina" } });
      expect(cookie(res, "access_token")).toBeTruthy();
    });

    it("links to an existing OTP user by email instead of duplicating", async () => {
      await login("shared@b.com"); // OTP user exists
      mockGoogle.verifyGoogleIdToken.mockResolvedValue({ sub: "g-2", email: "shared@b.com" });
      const res = await app.inject({
        method: "POST",
        url: "/auth/google",
        payload: { idToken: "tok" },
        remoteAddress: ip(),
      });
      expect(res.json().isNewUser).toBe(false);
      expect(await prisma.user.count()).toBe(1);
      expect(await prisma.externalIdentity.count({ where: { provider: "google" } })).toBe(1);
      expect(await prisma.googleIdentity.count()).toBe(0);
    });

    it("returns 401 for an invalid Google credential", async () => {
      mockGoogle.verifyGoogleIdToken.mockRejectedValue(
        new UnauthorizedError("Invalid or expired Google credential."),
      );
      const res = await app.inject({
        method: "POST",
        url: "/auth/google",
        payload: { idToken: "bad" },
        remoteAddress: ip(),
      });
      expect(res.statusCode).toBe(401);
    });
  });

  describe("refresh / theft detection", () => {
    it("rotates the session and invalidates the old (and reused) tokens", async () => {
      const res = await login("r@b.com");
      const oldRt = cookie(res, "refresh_token")!;

      const refreshed = await app.inject({
        method: "POST",
        url: "/auth/refresh",
        headers: { cookie: `refresh_token=${oldRt}` },
      });
      expect(refreshed.statusCode).toBe(200);
      const newRt = cookie(refreshed, "refresh_token")!;
      expect(newRt).not.toBe(oldRt);

      // Replaying the old token, once its reuse window is over, is refused...
      await prisma.refreshToken.updateMany({
        where: { replacedByTokenId: { not: null } },
        data: { revokedAt: new Date(Date.now() - 31_000) },
      });
      const replay = await app.inject({
        method: "POST",
        url: "/auth/refresh",
        headers: { cookie: `refresh_token=${oldRt}` },
      });
      expect(replay.statusCode).toBe(401);

      // ...and the theft response revoked the new token too.
      const after = await app.inject({
        method: "POST",
        url: "/auth/refresh",
        headers: { cookie: `refresh_token=${newRt}` },
      });
      expect(after.statusCode).toBe(401);
    });

    it("401s when no refresh cookie is present", async () => {
      const res = await app.inject({ method: "POST", url: "/auth/refresh" });
      expect(res.statusCode).toBe(401);
    });
  });

  describe("me / logout", () => {
    it("returns the authenticated user, and 401 without a token", async () => {
      const res = await login("me@b.com");
      const at = cookie(res, "access_token")!;
      const me = await app.inject({
        method: "GET",
        url: "/auth/me",
        headers: { cookie: `access_token=${at}` },
      });
      expect(me.statusCode).toBe(200);
      expect(me.json().user.email).toBe("me@b.com");

      expect((await app.inject({ method: "GET", url: "/auth/me" })).statusCode).toBe(401);
    });

    it("logout revokes the current refresh token", async () => {
      const res = await login("lo@b.com");
      const rt = cookie(res, "refresh_token")!;
      const out = await app.inject({
        method: "POST",
        url: "/auth/logout",
        headers: { cookie: `refresh_token=${rt}` },
      });
      expect(out.statusCode).toBe(200);
      const after = await app.inject({
        method: "POST",
        url: "/auth/refresh",
        headers: { cookie: `refresh_token=${rt}` },
      });
      expect(after.statusCode).toBe(401);
    });

    it("logout-all revokes every refresh token for the user", async () => {
      const res = await login("la@b.com");
      const at = cookie(res, "access_token")!;
      const rt = cookie(res, "refresh_token")!;
      const out = await app.inject({
        method: "POST",
        url: "/auth/logout-all",
        headers: { cookie: `access_token=${at}` },
      });
      expect(out.statusCode).toBe(200);
      const after = await app.inject({
        method: "POST",
        url: "/auth/refresh",
        headers: { cookie: `refresh_token=${rt}` },
      });
      expect(after.statusCode).toBe(401);
    });
  });
});
