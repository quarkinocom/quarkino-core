import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * The reuse interval of refresh-token rotation (`auth_refresh_reuse_seconds`).
 * Off by default; within the window a replay of the token just rotated is
 * answered with the same successor; after it, or for anything else, a replay
 * is theft and every session of the account ends, as before.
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
const { expectError } = await import("../../helpers/contract.js");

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

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

describe("POST /auth/refresh — the reuse interval", () => {
  it("is off by default: a replay a moment later is theft, and every session ends", async () => {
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

  it("🔴 after the window a replay is still theft and revokes the whole family", async () => {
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
