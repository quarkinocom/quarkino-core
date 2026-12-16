import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Endpoint QA — POST /auth/logout  (tier 2, no auth guard — works from the refresh cookie).
 * Scenarios: docs/endpoints/scenarios/auth/POST_auth_logout.md
 * Depends on: a session (POST /auth/otp/verify).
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
const { expectNoPii } = await import("../../helpers/contract.js");

describe("POST /auth/logout — end the session this request is carrying", () => {
  let app: FastifyInstance;
  let ipCounter = 0;
  const ip = () => `10.27.${Math.floor(++ipCounter / 250)}.${ipCounter % 250}`;
  const cookie = (res: Awaited<ReturnType<typeof app.inject>>, name: string) =>
    res.cookies.find((c) => c.name === name);

  /** A real sign-in, because logout's whole job is to undo one. */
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
    return {
      access: cookie(res, "access_token")!.value,
      refresh: cookie(res, "refresh_token")!.value,
    };
  }

  const logout = (cookies: string) =>
    app.inject({ method: "POST", url: "/auth/logout", headers: { cookie: cookies } });

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  it("S1 200 round-trip — the presented refresh token is revoked and stops working", async () => {
    const { access, refresh } = await session("out@b.com");

    const res = await logout(`access_token=${access}; refresh_token=${refresh}`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ message: "Logged out." });

    // The 200 proves nothing on its own. The row has to be revoked...
    const rows = await prisma.refreshToken.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.revokedAt, "the presented token must be revoked").not.toBeNull();

    // ...and the token has to actually stop working, which is the only
    // assertion a client would notice the absence of.
    const reuse = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: { cookie: `refresh_token=${refresh}` },
    });
    expect(reuse.statusCode).toBe(401);
  });

  it("S2 200 — both auth cookies are cleared on the way out", async () => {
    const { access, refresh } = await session("clear@b.com");
    const res = await logout(`access_token=${access}; refresh_token=${refresh}`);

    // Cleared, not merely un-set: the browser is told to drop them, and the
    // refresh cookie is scoped to /auth, so the clear has to match that path or
    // it silently leaves the cookie in place.
    const cleared = res.cookies.filter((c) => c.value === "");
    expect(cleared.map((c) => c.name).sort()).toEqual(["access_token", "refresh_token"]);
    expect(cleared.find((c) => c.name === "refresh_token")!.path).toBe("/auth");
    expect(cleared.find((c) => c.name === "access_token")!.path).toBe("/");
  });

  it("S3 200 — a DIFFERENT input: no cookies at all is still a 200", async () => {
    // Deliberate. Logging out is idempotent from the caller's side and must not
    // report on whether they had a session — a 401 here would make the endpoint
    // an oracle for cookie validity.
    const res = await app.inject({ method: "POST", url: "/auth/logout" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ message: "Logged out." });
  });

  it("S4 200 — logging out twice is idempotent and revokes once", async () => {
    const { access, refresh } = await session("twice@b.com");
    const cookies = `access_token=${access}; refresh_token=${refresh}`;

    const first = await logout(cookies);
    const revokedAt = (await prisma.refreshToken.findFirstOrThrow()).revokedAt;
    const second = await logout(cookies);

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    // The second call must not re-stamp the row: `revokedAt` is when the
    // session ended, and moving it would make the audit trail lie.
    expect((await prisma.refreshToken.findFirstOrThrow()).revokedAt).toEqual(revokedAt);
  });

  it("S5 200 — a garbage refresh token changes nothing and says nothing", async () => {
    const { refresh } = await session("garbage@b.com");

    const res = await logout("refresh_token=not-a-real-token");
    expect(res.statusCode).toBe(200);
    // The live session is untouched — a logout must not be a way to guess at
    // other people's tokens, and a wrong guess must be indistinguishable.
    const rows = await prisma.refreshToken.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.revokedAt).toBeNull();
    const stillWorks = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: { cookie: `refresh_token=${refresh}` },
    });
    expect(stillWorks.statusCode).toBe(200);
  });

  it("S6 🔴 200 — one person's logout does not end another person's session", async () => {
    const alice = await session("alice-out@b.com");
    const bob = await session("bob-out@b.com");

    await logout(`access_token=${alice.access}; refresh_token=${alice.refresh}`);

    const bobUser = await prisma.user.findUniqueOrThrow({ where: { email: "bob-out@b.com" } });
    const live = await prisma.refreshToken.count({
      where: { userId: bobUser.id, revokedAt: null },
    });
    expect(live, "Bob was not logging out").toBe(1);
    const bobStillIn = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: { cookie: `refresh_token=${bob.refresh}` },
    });
    expect(bobStillIn.statusCode).toBe(200);
  });

  it("S7 🔴 200 round-trip — only the presented session ends, not the account's others", async () => {
    // This is the whole difference between /auth/logout and /auth/logout-all,
    // and it is invisible in the status code. Two sign-ins for one person: the
    // phone logs out, the laptop stays in.
    const laptop = await session("two-devices@b.com");
    const phone = await session("two-devices@b.com");

    await logout(`access_token=${phone.access}; refresh_token=${phone.refresh}`);

    const user = await prisma.user.findUniqueOrThrow({ where: { email: "two-devices@b.com" } });
    expect(await prisma.refreshToken.count({ where: { userId: user.id, revokedAt: null } })).toBe(
      1,
    );
    const laptopStillIn = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: { cookie: `refresh_token=${laptop.refresh}` },
    });
    expect(laptopStillIn.statusCode).toBe(200);
  });

  it("S8 200 — the body carries no credential material", async () => {
    const { access, refresh } = await session("pii-out@b.com");
    const res = await logout(`access_token=${access}; refresh_token=${refresh}`);
    expectNoPii(res.json());
  });
});
