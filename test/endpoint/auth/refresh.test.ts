import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Endpoint QA — POST /auth/refresh  (tier 2, cookie-based).
 * Scenarios: docs/endpoints/scenarios/auth/POST_auth_refresh.md
 * Depends on: a valid session (POST /auth/otp/verify) providing a refresh_token.
 */
const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../../src/app.js");
const { resetDatabase, prisma } = await import("../../helpers/db.js");
const { expectPersisted } = await import("../../helpers/round-trip.js");
const { expectError, expectNoPii } = await import("../../helpers/contract.js");

describe("POST /auth/refresh", () => {
  let app: FastifyInstance;
  let ipCounter = 0;
  const ip = () => `10.23.0.${++ipCounter}`;
  const cookie = (res: Awaited<ReturnType<typeof app.inject>>, name: string) =>
    res.cookies.find((c) => c.name === name)?.value;

  /** Login and return the fresh cookie pair. */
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
    return { access: cookie(res, "access_token")!, refresh: cookie(res, "refresh_token")! };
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

  it("S1 200 round-trip — rotates the pair and the new access token authenticates /auth/me", async () => {
    const { refresh } = await session("refresh@b.com");
    const res = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: { cookie: `refresh_token=${refresh}` },
    });
    expect(res.statusCode).toBe(200);
    const newAccess = cookie(res, "access_token");
    const newRefresh = cookie(res, "refresh_token");
    expect(newAccess).toBeTruthy();
    expect(newRefresh).toBeTruthy();
    expect(newRefresh).not.toBe(refresh); // rotated

    const me = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie: `access_token=${newAccess}` },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().user).toMatchObject({ email: "refresh@b.com" });

    // The checks above prove the new pair works. They do not prove the OLD row
    // was retired, and rotation that issues a new token without revoking the
    // previous one is exactly the failure the theft-detection chain relies on
    // being impossible. So read both rows back.
    const rows = await prisma.refreshToken.findMany({ orderBy: { createdAt: "asc" } });
    expect(rows, "rotation must leave the consumed row alongside its replacement").toHaveLength(2);
    const [old, replacement] = rows;
    expect(old!.revokedAt, "the consumed refresh token must be revoked").not.toBeNull();
    expect(old!.replacedByTokenId, "the old row must point at its replacement").toBe(
      replacement!.id,
    );
    expect(replacement!.revokedAt, "the freshly issued token must be live").toBeNull();
  });

  it("S2 401 — no refresh cookie is rejected", async () => {
    const res = await app.inject({ method: "POST", url: "/auth/refresh" });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBeTruthy();
  });

  it("S3 401 — reusing a rotated (stale) refresh token is rejected (theft detection)", async () => {
    const { refresh } = await session("theft@b.com");
    // First rotation consumes the token.
    const first = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: { cookie: `refresh_token=${refresh}` },
    });
    expect(first.statusCode).toBe(200);
    // Replaying the now-stale token, once its reuse window is over, must fail.
    await prisma.refreshToken.updateMany({
      where: { replacedByTokenId: { not: null } },
      data: { revokedAt: new Date(Date.now() - 31_000) },
    });
    const replay = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: { cookie: `refresh_token=${refresh}` },
    });
    expect(replay.statusCode).toBe(401);

    // A 401 on its own would also be satisfied by "we simply refused it". The
    // documented behaviour is stronger: presenting a revoked token means the
    // chain is compromised, so every token in it is revoked.
    const user = await expectPersisted<{ id: string }>("user", { email: "theft@b.com" });
    const live = await prisma.refreshToken.count({
      where: { userId: user.id, revokedAt: null },
    });
    expect(live, "replaying a stale token must revoke the whole chain").toBe(0);
  });

  it("S4 401 — a garbage refresh token is rejected and mints nothing", async () => {
    expectError(
      await app.inject({
        method: "POST",
        url: "/auth/refresh",
        headers: { cookie: "refresh_token=not-a-real-token" },
      }),
      401,
    );
    expect(await prisma.refreshToken.count()).toBe(0);
  });

  it("S5 401 — a refresh token revoked by logging out no longer rotates", async () => {
    const { access, refresh } = await session("logged-out@b.com");
    await app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: { cookie: `access_token=${access}; refresh_token=${refresh}` },
    });
    expectError(
      await app.inject({
        method: "POST",
        url: "/auth/refresh",
        headers: { cookie: `refresh_token=${refresh}` },
      }),
      401,
    );
  });

  it("S6 200 — a DIFFERENT input: rotating twice in a row keeps one live token in the chain", async () => {
    // The ordinary case a browser produces across a long session. Each rotation
    // must retire exactly its predecessor — a chain that accumulated live tokens
    // would mean every past rotation is still a usable credential.
    const { refresh } = await session("twice-refresh@b.com");
    const first = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: { cookie: `refresh_token=${refresh}` },
    });
    const second = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: { cookie: `refresh_token=${cookie(first, "refresh_token")}` },
    });
    expect(second.statusCode).toBe(200);

    const user = await prisma.user.findUniqueOrThrow({ where: { email: "twice-refresh@b.com" } });
    expect(await prisma.refreshToken.count({ where: { userId: user.id } })).toBe(3);
    expect(
      await prisma.refreshToken.count({ where: { userId: user.id, revokedAt: null } }),
      "exactly one live token, however long the chain",
    ).toBe(1);
  });

  it("S9 🔴 401 — F-013: a device signed out by its owner that refreshes signs out nothing else", async () => {
    // Two devices. The owner signs the laptop out; later the laptop wakes up and
    // tries to refresh. That is an ended token, not a stolen one.
    const laptop = await session("two-devices@b.com");
    const phone = await session("two-devices@b.com");
    await app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: { cookie: `access_token=${laptop.access}; refresh_token=${laptop.refresh}` },
    });

    expectError(
      await app.inject({
        method: "POST",
        url: "/auth/refresh",
        headers: { cookie: `refresh_token=${laptop.refresh}` },
      }),
      401,
    );
    const stillIn = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: { cookie: `refresh_token=${phone.refresh}` },
    });
    expect(stillIn.statusCode, "the phone must not be signed out by the laptop").toBe(200);
  });

  it("S10 🔴 F-014: refreshes at one moment leave one living chain", async () => {
    const { refresh } = await session("racing-tabs@b.com");
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        app.inject({
          method: "POST",
          url: "/auth/refresh",
          headers: { cookie: `refresh_token=${refresh}` },
        }),
      ),
    );

    // Inside the reuse window every one of them is given the same successor (D-014).
    expect(results.map((res) => res.statusCode)).toEqual(Array(6).fill(200));
    expect(
      new Set(results.map((res) => res.cookies.find((c) => c.name === "refresh_token")?.value))
        .size,
    ).toBe(1);
    const user = await prisma.user.findUniqueOrThrow({ where: { email: "racing-tabs@b.com" } });
    expect(
      await prisma.refreshToken.count({ where: { userId: user.id, revokedAt: null } }),
      "exactly one live token: the winner's",
    ).toBe(1);
  });

  it("S11 🔴 401 — F-016: a disabled account's chain does not renew", async () => {
    const { refresh } = await session("disabled-chain@b.com");
    const user = await prisma.user.findUniqueOrThrow({ where: { email: "disabled-chain@b.com" } });
    // Set directly, as an import or a direct update would: nothing ended the
    // sessions on the way.
    await prisma.user.update({ where: { id: user.id }, data: { status: "DISABLED" } });

    expectError(
      await app.inject({
        method: "POST",
        url: "/auth/refresh",
        headers: { cookie: `refresh_token=${refresh}` },
      }),
      401,
    );
    expect(await prisma.refreshToken.count({ where: { userId: user.id, revokedAt: null } })).toBe(
      0,
    );
  });

  it("S7 🔴 401 — one account's refresh token cannot rotate into another account's session", async () => {
    const alice = await session("alice-refresh@b.com");
    await session("bob-refresh@b.com");

    const res = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: { cookie: `refresh_token=${alice.refresh}` },
    });
    expect(res.statusCode).toBe(200);

    // The subject comes from the stored row, not from anything the caller sent,
    // so the rotated session is Alice's and nobody else's.
    const me = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie: `access_token=${cookie(res, "access_token")}` },
    });
    expect(me.json().user).toMatchObject({ email: "alice-refresh@b.com" });
    const bob = await prisma.user.findUniqueOrThrow({ where: { email: "bob-refresh@b.com" } });
    expect(await prisma.refreshToken.count({ where: { userId: bob.id, revokedAt: null } })).toBe(1);
  });

  it("S8 200 — the body carries no credential material", async () => {
    const { refresh } = await session("pii-refresh@b.com");
    const res = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: { cookie: `refresh_token=${refresh}` },
    });
    // The new pair travels in cookies. A body that echoed either token would put
    // a credential everywhere a response body goes.
    expectNoPii(res.json());
    expect(res.json()).toEqual({ message: "Session refreshed." });
  });
});
