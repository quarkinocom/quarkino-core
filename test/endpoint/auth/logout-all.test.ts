import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Endpoint QA — POST /auth/logout-all  (tier 2, user).
 * Scenarios: docs/endpoints/scenarios/auth/POST_auth_logout_all.md
 * Depends on: a session (POST /auth/otp/verify).
 *
 * The endpoint somebody reaches for after losing a laptop, so the property that
 * matters is completeness: every device, not the one in front of them.
 */
const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  transactionalEmailQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { expectError, expectNoPii } = await import("../../helpers/contract.js");

describe("POST /auth/logout-all — end every session this account has", () => {
  let app: FastifyInstance;
  let ipCounter = 0;
  const ip = () => `10.28.${Math.floor(++ipCounter / 250)}.${ipCounter % 250}`;
  const cookieOf = (res: Awaited<ReturnType<typeof app.inject>>, name: string) =>
    res.cookies.find((c) => c.name === name)?.value;

  async function session(email: string) {
    const address = ip();
    await app.inject({
      method: "POST",
      url: "/auth/otp/request",
      payload: { email },
      remoteAddress: address,
    });
    const code = (
      mockNotify.notify.mock.calls.filter((c) => c[0] === "auth.otp_code").at(-1)?.[1] as {
        code?: string;
      }
    )?.code;
    const res = await app.inject({
      method: "POST",
      url: "/auth/otp/verify",
      payload: { email, code },
      remoteAddress: address,
    });
    return { access: cookieOf(res, "access_token")!, refresh: cookieOf(res, "refresh_token")! };
  }

  const logoutAll = (cookie?: string) =>
    app.inject({
      method: "POST",
      url: "/auth/logout-all",
      ...(cookie ? { headers: { cookie } } : {}),
    });

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  it("S1 200 round-trip — every device is signed out, not just this one", async () => {
    const laptop = await session("all@b.com");
    const phone = await session("all@b.com");

    // Signed in from the laptop, ending both.
    const res = await logoutAll(`access_token=${laptop.access}`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ message: "Logged out of all devices." });

    const user = await prisma.user.findUniqueOrThrow({ where: { email: "all@b.com" } });
    expect(
      await prisma.refreshToken.count({ where: { userId: user.id, revokedAt: null } }),
      "no session may survive",
    ).toBe(0);

    // The rows being revoked is the mechanism; this is the behaviour. BOTH
    // refresh tokens have to be dead, including the one that was never
    // presented — which is the entire point of the endpoint.
    for (const [device, token] of [
      ["laptop", laptop.refresh],
      ["phone", phone.refresh],
    ] as const) {
      const res = await app.inject({
        method: "POST",
        url: "/auth/refresh",
        headers: { cookie: `refresh_token=${token}` },
      });
      expect(res.statusCode, `the ${device} session must be dead`).toBe(401);
    }
  });

  it("S2 200 — this request's own cookies are cleared too", async () => {
    const { access } = await session("clear-all@b.com");
    const res = await logoutAll(`access_token=${access}`);
    const cleared = res.cookies.filter((c) => c.value === "");
    expect(cleared.map((c) => c.name).sort()).toEqual(["access_token", "refresh_token"]);
  });

  it("S3 401 — no credentials at all", async () => {
    const res = await logoutAll();
    expectError(res, 401, "UNAUTHORIZED");
  });

  it("S4 401 — a garbage token", async () => {
    expectError(await logoutAll("access_token=not.a.jwt"), 401, "UNAUTHORIZED");
  });

  it("S5 401 — an expired token", async () => {
    const user = await prisma.user.create({ data: { email: "stale-all@b.com", role: "CUSTOMER" } });
    const expired = app.jwt.sign({ userId: user.id }, { expiresIn: "-1s" });
    expectError(await logoutAll(`access_token=${expired}`), 401, "UNAUTHORIZED");
  });

  it("S6 🔴 401 — a 2FA challenge token cannot end an account's sessions", async () => {
    // The guard rejects any purpose-scoped token. Without it, the challenge
    // handed out in the first step of a login — which travels in a RESPONSE
    // BODY, not an HttpOnly cookie — would be enough to log somebody out.
    const { refresh } = await session("challenge-all@b.com");
    const user = await prisma.user.findUniqueOrThrow({
      where: { email: "challenge-all@b.com" },
    });
    const challenge = app.jwt.sign({ userId: user.id, purpose: "2fa", ctx: "customer" });

    expectError(await logoutAll(`access_token=${challenge}`), 401, "UNAUTHORIZED");
    // And nothing was revoked on the way to that 401.
    expect(await prisma.refreshToken.count({ where: { userId: user.id, revokedAt: null } })).toBe(
      1,
    );
    const stillIn = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: { cookie: `refresh_token=${refresh}` },
    });
    expect(stillIn.statusCode).toBe(200);
  });

  it("S7 🔴 200 — one account's logout-all leaves another account alone", async () => {
    const alice = await session("alice-all@b.com");
    const bob = await session("bob-all@b.com");

    await logoutAll(`access_token=${alice.access}`);

    const bobUser = await prisma.user.findUniqueOrThrow({ where: { email: "bob-all@b.com" } });
    expect(
      await prisma.refreshToken.count({ where: { userId: bobUser.id, revokedAt: null } }),
    ).toBe(1);
    const bobStillIn = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: { cookie: `refresh_token=${bob.refresh}` },
    });
    expect(bobStillIn.statusCode).toBe(200);
  });

  it("S8 200 then 401 — logging out everywhere logs out THIS session too (#864)", async () => {
    const only = await session("once-all@b.com");
    expect((await logoutAll(`access_token=${only.access}`)).statusCode).toBe(200);

    // 🔴 INVERTED in W4.7, and the comment it replaces was a statement of the
    // defect. It read: "the access token is still valid (it is a JWT with its
    // own TTL and nothing revokes it), so the second call is a clean 200".
    //
    // "Nothing revokes it" IS #864. The access token carried no session id, so
    // `authenticate` could ask whether the ACCOUNT was still allowed in and
    // never whether the SESSION was — and an endpoint whose entire purpose is
    // "end every session this account has" left the caller's own session
    // working for the remaining life of its token.
    //
    // The second call is now a 401 because the first one did what it says. That
    // is not a loss of idempotence: the operation is idempotent on the ROWS, and
    // the assertion below still checks them.
    expect(
      (await logoutAll(`access_token=${only.access}`)).statusCode,
      "the token that ended every session must not still be a session",
    ).toBe(401);

    const user = await prisma.user.findUniqueOrThrow({ where: { email: "once-all@b.com" } });
    expect(await prisma.refreshToken.count({ where: { userId: user.id, revokedAt: null } })).toBe(
      0,
    );
  });

  it("S9 401 — a deactivated account's live token stops working here too", async () => {
    const { access } = await session("banned-all@b.com");
    await prisma.user.update({
      where: { email: "banned-all@b.com" },
      data: { status: "DISABLED" },
    });
    expectError(await logoutAll(`access_token=${access}`), 401, "UNAUTHORIZED");
  });

  it("S10 200 — the body carries no credential material", async () => {
    const { access } = await session("pii-all@b.com");
    expectNoPii((await logoutAll(`access_token=${access}`)).json());
  });
});
