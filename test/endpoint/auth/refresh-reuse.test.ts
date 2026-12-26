import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * The reuse interval of refresh-token rotation (`auth_refresh_reuse_seconds`).
 * D-014, #205: thirty seconds by default; within it a replay of the token just
 * rotated is answered with the same successor; after it, or for anything else, a
 * replay is theft and ends the session it belongs to, and only that one.
 */
const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => mockNotify);

/**
 * Two refreshes that have both read the token as live and are both about to
 * take it: neither goes on until the other has arrived.
 */
let meet: (() => Promise<void>) | null = null;
vi.mock("../../../src/repositories/auth/refresh-token.repository.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../../src/repositories/auth/refresh-token.repository.js")
  >("../../../src/repositories/auth/refresh-token.repository.js");
  return {
    ...actual,
    rotateRefreshTokenRow: async (...args: Parameters<typeof actual.rotateRefreshTokenRow>) => {
      if (meet) await meet();
      return actual.rotateRefreshTokenRow(...args);
    },
  };
});

function rendezvous(n: number) {
  let arrived = 0;
  let release!: () => void;
  const all = new Promise<void>((resolve) => (release = resolve));
  return {
    arrive: async () => {
      arrived += 1;
      if (arrived >= n) release();
      await all;
    },
    met: () => arrived >= n,
  };
}

const { buildApp } = await import("../../../src/app.js");
const { resetDatabase, prisma } = await import("../../helpers/db.js");
const { expectError } = await import("../../helpers/contract.js");
const { hashOpaqueToken } = await import("../../../src/utils/crypto.js");
const {
  endRefreshTokenChain,
  revokeAllRefreshTokensForUser,
  revokeOtherRefreshTokensForUser,
  rotateRefreshTokenRow,
} = await import("../../../src/repositories/auth/refresh-token.repository.js");
const { REFRESH_REUSE_SECONDS_DEFAULT } =
  await import("../../../src/services/settings/auth-settings.js");
const { settingSpecs } = await import("../../../src/services/settings/setting-specs.js");

let app: FastifyInstance;
let ipCounter = 0;
const ip = () => `10.24.0.${++ipCounter}`;
const cookie = (res: Awaited<ReturnType<typeof app.inject>>, name: string) =>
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
  return { access: cookie(res, "access_token")!, refresh: cookie(res, "refresh_token")! };
}

const refresh = (token: string) =>
  app.inject({
    method: "POST",
    url: "/auth/refresh",
    headers: { cookie: `refresh_token=${token}` },
  });

async function reuseSeconds(value: number) {
  await prisma.setting.upsert({
    where: { key: "auth_refresh_reuse_seconds" },
    update: { value },
    create: { key: "auth_refresh_reuse_seconds", group: "auth", label: "x", type: "NUMBER", value },
  });
}

const liveTokens = (email: string) =>
  prisma.refreshToken.count({ where: { user: { email }, revokedAt: null } });

/** The rotation of this token happened `seconds` ago: the row's clock is moved. */
const rotatedAgo = (token: string, seconds: number) =>
  prisma.refreshToken.update({
    where: { tokenHash: hashOpaqueToken(token) },
    data: { revokedAt: new Date(Date.now() - seconds * 1000) },
  });

const reuseAudits = () =>
  prisma.auditLog.findMany({
    where: { action: { startsWith: "account.session.reuse" } },
    orderBy: { createdAt: "asc" },
  });

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  meet = null;
});

describe("POST /auth/refresh — the reuse interval", () => {
  it("🔴 is thirty seconds by default: a client that lost the answer asks again and goes on", async () => {
    expect(settingSpecs().find((s) => s.key === "auth_refresh_reuse_seconds")?.value).toBe(30);
    expect(REFRESH_REUSE_SECONDS_DEFAULT).toBe(30);
    const { refresh: first } = await session("default@b.com");
    const successor = cookie(await refresh(first), "refresh_token");
    await rotatedAgo(first, 25);
    const again = await refresh(first);
    expect(again.statusCode, again.body).toBe(200);
    expect(cookie(again, "refresh_token")).toBe(successor);
  });

  it("switched off, a replay a moment later is theft", async () => {
    await reuseSeconds(0);
    const { refresh: first } = await session("off@b.com");
    expect((await refresh(first)).statusCode).toBe(200);
    expect(expectError(await refresh(first), 401).key).toBe("auth.refresh_reused");
    expect(await liveTokens("off@b.com")).toBe(0);
  });

  it("🔴 within the window answers a replay with the SAME successor, and no second chain", async () => {
    await reuseSeconds(10);
    const { refresh: first } = await session("on@b.com");
    const rotated = await refresh(first);
    expect(rotated.statusCode).toBe(200);
    const successor = cookie(rotated, "refresh_token")!;

    const replay = await refresh(first);
    expect(replay.statusCode, replay.body).toBe(200);
    expect(cookie(replay, "refresh_token")).toBe(successor);
    const me = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie: `access_token=${cookie(replay, "access_token")}` },
    });
    expect(me.statusCode).toBe(200);

    // One session, one live token: the replay minted no row.
    expect(await prisma.refreshToken.count({ where: { user: { email: "on@b.com" } } })).toBe(2);
    expect(await liveTokens("on@b.com")).toBe(1);
    // And the successor goes on rotating as usual.
    expect((await refresh(successor)).statusCode).toBe(200);
  });

  it("🔴 after the window a replay is still theft and ends the session", async () => {
    await reuseSeconds(10);
    const { refresh: first } = await session("late@b.com");
    expect((await refresh(first)).statusCode).toBe(200);
    // The rotation happened eleven seconds ago: the row's clock is moved.
    await prisma.refreshToken.updateMany({
      where: { user: { email: "late@b.com" }, replacedByTokenId: { not: null } },
      data: { revokedAt: new Date(Date.now() - 11_000) },
    });
    expect(expectError(await refresh(first), 401).key).toBe("auth.refresh_reused");
    expect(await liveTokens("late@b.com")).toBe(0);
  });

  it("🔴 answers only the token just rotated: an older one of the chain is theft", async () => {
    await reuseSeconds(10);
    const { refresh: first } = await session("older@b.com");
    const second = cookie(await refresh(first), "refresh_token")!;
    expect((await refresh(second)).statusCode).toBe(200);
    expect(expectError(await refresh(first), 401).key).toBe("auth.refresh_reused");
    expect(await liveTokens("older@b.com")).toBe(0);
  });

  it("🔴 a successor signed out is not handed back: the replay is theft", async () => {
    await reuseSeconds(10);
    const { refresh: first } = await session("signed-out@b.com");
    const rotated = await refresh(first);
    await app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: {
        cookie: `access_token=${cookie(rotated, "access_token")}; refresh_token=${cookie(rotated, "refresh_token")}`,
      },
    });
    expect(expectError(await refresh(first), 401).key).toBe("auth.refresh_reused");
  });

  it("does not hand the successor to an account disabled meanwhile", async () => {
    await reuseSeconds(10);
    const { refresh: first } = await session("disabled@b.com");
    expect((await refresh(first)).statusCode).toBe(200);
    await prisma.user.update({ where: { email: "disabled@b.com" }, data: { status: "DISABLED" } });
    expectError(await refresh(first), 401);
  });
});

describe("POST /auth/refresh — a reuse ends its own session (#205, D-014)", () => {
  it("🔴 and no other of the person's; the log says so, with no token in it; the holder is told why", async () => {
    const stolen = await session("two@b.com");
    const other = await session("two@b.com");
    const holder = cookie(await refresh(stolen.refresh), "refresh_token")!;
    await rotatedAgo(stolen.refresh, 31);

    const replay = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: { cookie: `refresh_token=${stolen.refresh}`, "user-agent": "thief/1.0" },
      remoteAddress: "203.0.113.66",
    });
    expect(expectError(replay, 401).key).toBe("auth.refresh_reused");

    // The holder's next refresh says why, not only that it is over.
    expect(expectError(await refresh(holder), 401).key).toBe("auth.refresh_reused");
    // And their activity lists it.
    const feed = await app.inject({
      method: "GET",
      url: "/me/security/activity",
      headers: { cookie: `access_token=${other.access}` },
    });
    expect(feed.statusCode, feed.body).toBe(200);
    expect((feed.json() as { items: { type: string }[] }).items.map((item) => item.type)).toContain(
      "account.session.reuse_ended",
    );
    // The session signed in on the other device goes on.
    expect(await liveTokens("two@b.com")).toBe(1);
    expect((await refresh(other.refresh)).statusCode).toBe(200);

    // One entry, although the session was asked for twice after it ended.
    expectError(await refresh(stolen.refresh), 401);
    const audits = await reuseAudits();
    const { id: userId } = await prisma.user.findUniqueOrThrow({ where: { email: "two@b.com" } });
    const ended = await prisma.refreshToken.findUniqueOrThrow({
      where: { tokenHash: hashOpaqueToken(holder) },
    });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      action: "account.session.reuse_ended",
      actorId: null,
      targetId: userId,
      metadata: { sessionId: ended.id, ipAddress: "203.0.113.66", userAgent: "thief/1.0" },
    });
    const written = JSON.stringify(audits);
    for (const token of [stolen.refresh, holder]) {
      expect(written).not.toContain(token);
      expect(written).not.toContain(hashOpaqueToken(token));
    }
  });

  it("a session ended any other way is still only invalid", async () => {
    const { refresh: token } = await session("plain@b.com");
    await app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: { cookie: `refresh_token=${token}` },
    });
    expect(expectError(await refresh(token), 401).key).toBe("auth.refresh_invalid");
    expect(await reuseAudits()).toEqual([]);
  });

  it("🔴 a thief answered inside the window holds the owner's token, not a second chain, and leaves a trace", async () => {
    const { refresh: first } = await session("fork@b.com");
    const owner = cookie(await refresh(first), "refresh_token")!;
    const thief = cookie(await refresh(first), "refresh_token")!;
    expect(thief).toBe(owner);
    expect(await liveTokens("fork@b.com")).toBe(1);
    expect((await reuseAudits()).map((a) => a.action)).toEqual(["account.session.reuse_answered"]);

    // The owner goes on. The thief, later, presents what they were given.
    const next = cookie(await refresh(owner), "refresh_token")!;
    await rotatedAgo(owner, 31);
    expect(expectError(await refresh(thief), 401).key).toBe("auth.refresh_reused");
    expect(await liveTokens("fork@b.com")).toBe(0);
    expect(expectError(await refresh(next), 401).key).toBe("auth.refresh_reused");
  });

  it("🔴 a token three rotations old still reaches the live end of its chain", async () => {
    const { refresh: first } = await session("old@b.com");
    let token = first;
    for (let i = 0; i < 3; i += 1) token = cookie(await refresh(token), "refresh_token")!;
    expect(expectError(await refresh(first), 401).key).toBe("auth.refresh_reused");
    expect(await liveTokens("old@b.com")).toBe(0);
  });
});

describe("POST /auth/refresh — two at one moment", () => {
  it("🔴 both are answered with one successor, and one chain lives", async () => {
    const { refresh: token } = await session("tabs@b.com");
    const both = rendezvous(2);
    meet = both.arrive;
    const answers = await Promise.all([refresh(token), refresh(token)]);
    expect(both.met()).toBe(true);
    expect(answers.map((res) => res.statusCode)).toEqual([200, 200]);
    const [a, b] = answers.map((res) => cookie(res, "refresh_token"));
    expect(a).toBe(b);
    expect(await prisma.refreshToken.count({ where: { user: { email: "tabs@b.com" } } })).toBe(2);
    expect(await liveTokens("tabs@b.com")).toBe(1);
  });

  it("🔴 with the window off the second is refused, and nothing is ended: it is not theft", async () => {
    await reuseSeconds(0);
    const { refresh: token } = await session("tabs-off@b.com");
    const both = rendezvous(2);
    meet = both.arrive;
    const answers = await Promise.all([refresh(token), refresh(token)]);
    expect(both.met()).toBe(true);
    expect(answers.map((res) => res.statusCode).sort()).toEqual([200, 401]);
    expect(
      expectError(
        answers.find((r) => r.statusCode === 401)!,
        401,
      ).key,
    ).toBe("auth.refresh_invalid");
    expect(await liveTokens("tabs-off@b.com")).toBe(1);
  });

  it("🔴 a session ended while it is being rotated does not go on under the new token", async () => {
    const { refresh: token } = await session("race@b.com");
    const row = await prisma.refreshToken.findUniqueOrThrow({
      where: { tokenHash: hashOpaqueToken(token) },
    });
    let ending: Promise<string | null> | undefined;
    const successor = await rotateRefreshTokenRow(
      row.id,
      {
        userId: row.userId,
        expiresAt: row.expiresAt,
        tokenHash: "successor-of-the-race",
      },
      async () => {
        // The rotation is written and not committed. The ending must wait for it.
        ending = endRefreshTokenChain(row.id, row.userId);
        await vi.waitFor(
          async () => {
            const [waiting] = await prisma.$queryRaw<{ n: number }[]>`
              SELECT count(*)::int AS n FROM pg_stat_activity
               WHERE datname = current_database() AND wait_event_type = 'Lock'`;
            expect(waiting!.n).toBeGreaterThan(0);
          },
          { timeout: 4_000, interval: 20 },
        );
      },
    );
    expect(await ending).toBe(successor!.id);
    expect(await liveTokens("race@b.com")).toBe(0);
  });

  /**
   * Runs `act` while the person's one session is being rotated: the rotation is
   * written and not committed, and is let go once something waits for it.
   */
  async function whileRotating<T>(token: string, act: () => Promise<T>) {
    const row = await prisma.refreshToken.findUniqueOrThrow({
      where: { tokenHash: hashOpaqueToken(token) },
    });
    let acting!: Promise<T>;
    const successor = await rotateRefreshTokenRow(
      row.id,
      { userId: row.userId, expiresAt: row.expiresAt, tokenHash: `successor-of-${row.id}` },
      async () => {
        acting = act();
        await vi.waitFor(
          async () => {
            const [waiting] = await prisma.$queryRaw<{ n: number }[]>`
              SELECT count(*)::int AS n FROM pg_stat_activity
               WHERE datname = current_database() AND wait_event_type = 'Lock'`;
            expect(waiting!.n).toBeGreaterThan(0);
          },
          { timeout: 4_000, interval: 20 },
        );
      },
    );
    return { answer: await acting, successor: successor! };
  }

  it("🔴 #349: signing out while the session is being refreshed leaves no living session", async () => {
    const { refresh: token } = await session("out@b.com");
    const row = await prisma.refreshToken.findUniqueOrThrow({
      where: { tokenHash: hashOpaqueToken(token) },
    });
    // The browser's push registration moves with the rotation, and goes with the sign-out.
    await prisma.pushSubscription.create({
      data: {
        userId: row.userId,
        sessionId: row.id,
        endpoint: "https://push.test/out",
        p256dh: "k",
        auth: "a",
      },
    });
    const { answer } = await whileRotating(token, async () =>
      app.inject({
        method: "POST",
        url: "/auth/logout",
        headers: { cookie: `refresh_token=${token}` },
      }),
    );
    expect(answer.statusCode).toBe(200);
    expect(await liveTokens("out@b.com")).toBe(0);
    expect(await prisma.pushSubscription.count({ where: { userId: row.userId } })).toBe(0);
  });

  it("🔴 #349: nor does ending every session of a person", async () => {
    const { refresh: token } = await session("all@b.com");
    await session("all@b.com");
    const { userId } = await prisma.refreshToken.findUniqueOrThrow({
      where: { tokenHash: hashOpaqueToken(token) },
    });
    const { answer } = await whileRotating(token, () => revokeAllRefreshTokensForUser(userId));
    expect(answer.count).toBe(2);
    expect(await liveTokens("all@b.com")).toBe(0);
  });

  it("🔴 #349: ending the others keeps the session that asked, under its new token too", async () => {
    const { refresh: mine } = await session("keep@b.com");
    const { refresh: other } = await session("keep@b.com");
    const kept = await prisma.refreshToken.findUniqueOrThrow({
      where: { tokenHash: hashOpaqueToken(mine) },
    });
    // The asker's own access token still names the row its session has just left.
    const renewed = cookie(await refresh(mine), "refresh_token")!;
    await whileRotating(other, () => revokeOtherRefreshTokensForUser(kept.userId, kept.id));
    const live = await prisma.refreshToken.findMany({
      where: { userId: kept.userId, revokedAt: null },
    });
    expect(live.map((row) => row.tokenHash)).toEqual([hashOpaqueToken(renewed)]);
  });
});
