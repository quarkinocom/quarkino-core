import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

// A handler that enqueues is given a double. Redis itself is real: the count of
// a person's connections is a script in it, and a double would test the double.
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asUser } = await import("../../helpers/actors.js");
const { setFeature } = await import("../../helpers/features.js");
const { baseUrl, closeSockets, closeStreams, handshakeWs, openSse } =
  await import("../../helpers/realtime.js");
const { realtimeApi, resetRealtimeLossesForTests } =
  await import("../../../src/services/realtime/api.js");
const { realtimeRedis } = await import("../../../src/services/realtime/log.js");
const { setRealtimeLimitsClockForTests, STALE_AFTER_HEARTBEATS } =
  await import("../../../src/services/realtime/limits.js");
const { connectionEndsAt } = await import("../../../src/services/realtime/settings.js");
const { lastHour, resetRealtimeStatsForTests } =
  await import("../../../src/services/realtime/stats.js");
const { ANSWER_READERS, PROBE_MODULES, answerKind, boardKind, freshId } =
  await import("./_fixtures.js");

/**
 * How many live connections there may be (M81 T81.4).
 *
 * Every case opens real connections to listening apps and counts in a real
 * Redis. Two apps stand for two API processes: each has a hub of its own, and
 * they share the store, which is all two processes share.
 *
 * ## What this file is for
 *
 * A ceiling's failure is silent in both directions. One that does not hold
 * lets a sixth connection in, and the sixth works. One that holds too well
 * locks a person out after a process died, and every request before the lock
 * was fine. So the cases here are the ones where the wrong implementation
 * still answers correctly most of the time: the count across two processes
 * (AC2), twelve openings at once (the race), the process that stopped without
 * a word (AC3), and the place given back when a connection closes (AC1).
 */

const setSetting = (key: string, value: number) =>
  prisma.setting.upsert({
    where: { key },
    update: { value },
    create: { key, group: "realtime", label: key, type: "NUMBER", value },
  });

/** The person's count as the store holds it: read back after every opening and closing. */
const counted = (userId: string) => realtimeRedis()!.zcard(`rt:conns:${userId}`);

const errorOf = async (stream: { body: () => Promise<string> }) =>
  (
    JSON.parse(await stream.body()) as {
      error: { key: string; details?: { retryAfterSeconds?: number } };
    }
  ).error;

describe("GET /realtime/sse — the ceilings on live connections, per person and per process (T81.4)", () => {
  let app: FastifyInstance;
  let other: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp({ modules: PROBE_MODULES });
    other = await buildApp({ modules: PROBE_MODULES });
    await Promise.all([app.ready(), other.ready()]);
  });
  afterAll(async () => {
    await Promise.all([closeSockets(), closeStreams()]);
    await Promise.all([app.close(), other.close()]);
  });
  beforeEach(async () => {
    await resetDatabase();
    await setFeature("realtime", true);
    resetRealtimeLossesForTests();
    resetRealtimeStatsForTests();
    ANSWER_READERS.clear();
  });
  afterEach(async () => {
    setRealtimeLimitsClockForTests(null);
    app.realtimeHub.seats.refreshing = true;
    other.realtimeHub.seats.refreshing = true;
    await Promise.all([closeSockets(), closeStreams()]);
    // Every place was given back: the next case starts from an empty process.
    await expect.poll(() => app.realtimeHub.stats().connections).toBe(0);
    await expect.poll(() => other.realtimeHub.stats().connections).toBe(0);
  });

  /** An answer's topic the person may read. */
  const answerFor = (userId: string) => {
    const id = freshId();
    ANSWER_READERS.set(id, userId);
    return realtimeApi.topic(answerKind, id);
  };
  const board = () => realtimeApi.topic(boardKind, freshId());

  /** Open one stream as a person and wait until the hub has it. */
  const stream = async (on: FastifyInstance, user: { id: string; cookie: string }) => {
    const opened = await openSse(on, {
      topics: [answerFor(user.id)],
      headers: { cookie: user.cookie },
    });
    if (opened.status === 200) await opened.nextEvent();
    return opened;
  };

  it("AC1 — a person with five connections is refused a sixth with 429 realtime.too_many_connections, on either transport, and let in again after one closes", async () => {
    const user = await asUser(app);
    // Both transports are one person's connections: three streams and two sockets.
    const streams = [await stream(app, user), await stream(app, user), await stream(app, user)];
    const sockets = [
      await handshakeWs(app, { headers: { cookie: user.cookie } }),
      await handshakeWs(app, { headers: { cookie: user.cookie } }),
    ];
    expect(streams.map((opened) => opened.status)).toEqual([200, 200, 200]);
    expect(sockets.map((opened) => opened.status)).toEqual([101, 101]);
    expect(await counted(user.id)).toBe(5);

    const sixth = await stream(app, user);
    expect(sixth.status).toBe(429);
    const refusal = await errorOf(sixth);
    expect(refusal.key).toBe("realtime.too_many_connections");
    // The header and the envelope say the same wait: a heartbeat, 15 seconds.
    expect(sixth.headers.get("retry-after")).toBe("15");
    expect(refusal.details?.retryAfterSeconds).toBe(15);
    const sixthSocket = await handshakeWs(app, { headers: { cookie: user.cookie } });
    expect(sixthSocket.status).toBe(429);
    expect((sixthSocket as { body: string }).body).toContain("realtime.too_many_connections");
    // A refusal took no place and opened nothing.
    expect(await counted(user.id)).toBe(5);
    expect(app.realtimeHub.stats().connections).toBe(5);
    expect(lastHour().refusedPerPerson).toBe(2);

    // Another person is not counted with this one.
    const someoneElse = await asUser(app);
    expect((await stream(app, someoneElse)).status).toBe(200);

    await streams[0]!.close();
    await expect.poll(() => app.realtimeHub.stats().connections).toBe(5);
    expect(await counted(user.id)).toBe(4);
    const again = await stream(app, user);
    expect(again.status).toBe(200);
    expect(await counted(user.id)).toBe(5);

    // A socket's place comes back the same way.
    await sockets[0]!.client!.close();
    await expect.poll(() => counted(user.id)).toBe(4);
    expect((await handshakeWs(app, { headers: { cookie: user.cookie } })).status).toBe(101);
    expect(await counted(user.id)).toBe(5);
  });

  it("AC2 — with three connections of a person on each of two apps and a ceiling of six, a seventh on either is refused", async () => {
    await setSetting("realtime_max_connections_per_user", 6);
    const user = await asUser(app);
    for (let index = 0; index < 3; index += 1) {
      expect((await stream(app, user)).status).toBe(200);
      expect((await stream(other, user)).status).toBe(200);
    }
    // Neither process holds six: only the store knows there are.
    expect(app.realtimeHub.stats().connections).toBe(3);
    expect(other.realtimeHub.stats().connections).toBe(3);
    expect(await counted(user.id)).toBe(6);

    for (const on of [app, other]) {
      const seventh = await stream(on, user);
      expect(seventh.status).toBe(429);
      expect((await errorOf(seventh)).key).toBe("realtime.too_many_connections");
    }
    expect(await counted(user.id)).toBe(6);
  });

  it("🔴 AC2 — twelve openings at once across two apps, under a ceiling of five: exactly five are let in", async () => {
    const user = await asUser(app);
    const topic = answerFor(user.id);
    // At once, six through each app: a count that was read and then written in
    // two steps lets in as many as read it before the first write.
    const opened = await Promise.all(
      Array.from({ length: 12 }, (_unused, index) =>
        openSse(index % 2 === 0 ? app : other, {
          topics: [topic],
          headers: { cookie: user.cookie },
        }),
      ),
    );
    const statuses = opened.map((one) => one.status).sort();
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429, 429, 429, 429, 429, 429, 429]);
    expect(await counted(user.id)).toBe(5);
    await expect
      .poll(() => app.realtimeHub.stats().connections + other.realtimeHub.stats().connections)
      .toBe(5);
  });

  it("AC3 — a process that stops without closing its connections locks the person out for three heartbeats and no longer", async () => {
    let now = Date.now();
    setRealtimeLimitsClockForTests(() => now);
    const heartbeatMs = 15_000;
    const user = await asUser(app);
    for (let index = 0; index < 5; index += 1) {
      expect((await stream(other, user)).status).toBe(200);
    }
    // The process dies as far as the store can tell: it says nothing more, and
    // removes nothing. (Its connections are still open here; a dead process's
    // are not, and the store cannot know the difference.)
    other.realtimeHub.seats.refreshing = false;
    expect(await counted(user.id)).toBe(5);
    expect((await stream(app, user)).status).toBe(429);

    // One millisecond short of three heartbeats: still counted.
    now += heartbeatMs * STALE_AFTER_HEARTBEATS - 1;
    expect((await stream(app, user)).status).toBe(429);
    expect(await counted(user.id)).toBe(5);

    // Past it: what nobody refreshed no longer counts, and the person is let in.
    now += 2;
    const back = await stream(app, user);
    expect(back.status).toBe(200);
    expect(await counted(user.id)).toBe(1);
  });

  it("AC3 — a process that is alive keeps its connections counted past three heartbeats", async () => {
    let now = Date.now();
    setRealtimeLimitsClockForTests(() => now);
    const user = await asUser(app);
    for (let index = 0; index < 5; index += 1) {
      expect((await stream(other, user)).status).toBe(200);
    }
    // Four heartbeats pass, a heartbeat at a time, and the hub's timer says
    // each time that the five are alive.
    for (let beat = 0; beat < 4; beat += 1) {
      now += 15_000;
      const at = now;
      await expect
        .poll(
          async () => {
            // The oldest score of the five: none was left behind by the refresh.
            const [, score] = await realtimeRedis()!.zrangebyscore(
              `rt:conns:${user.id}`,
              "-inf",
              "+inf",
              "WITHSCORES",
            );
            return Number(score);
          },
          { timeout: 5_000 },
        )
        .toBe(at);
    }
    expect((await stream(app, user)).status).toBe(429);
    expect(await counted(user.id)).toBe(5);
  });

  it("AC7 — a ceiling changed in the panel holds the next connection, with no restart", async () => {
    const admin = await asAdmin(app);
    const user = await asUser(app);
    await setSetting("realtime_max_connections_per_user", 5);
    await setSetting("realtime_max_topics_per_connection", 16);
    const save = async (key: string, value: number) => {
      const res = await app.inject({
        method: "PATCH",
        url: `/admin/settings/${key}`,
        headers: { cookie: admin.cookie },
        payload: { value },
      });
      expect(res.statusCode, res.body).toBe(200);
      expect((await prisma.setting.findUniqueOrThrow({ where: { key } })).value).toBe(value);
    };

    await save("realtime_max_connections_per_user", 2);
    expect((await stream(app, user)).status).toBe(200);
    expect((await stream(app, user)).status).toBe(200);
    const third = await stream(app, user);
    expect(third.status).toBe(429);
    expect(third.headers.get("retry-after")).toBe("15");

    // Raised: the same person, the same process, the next request.
    await save("realtime_max_connections_per_user", 3);
    expect((await stream(app, user)).status).toBe(200);
    expect(await counted(user.id)).toBe(3);

    // The topics a connection may carry are read the same way.
    await save("realtime_max_topics_per_connection", 2);
    const someone = await asUser(app);
    const three = [answerFor(someone.id), answerFor(someone.id), answerFor(someone.id)];
    const tooMany = await openSse(app, { topics: three, headers: { cookie: someone.cookie } });
    expect(tooMany.status).toBe(400);
    expect((await errorOf(tooMany)).key).toBe("realtime.too_many_topics");
    const two = await openSse(app, {
      topics: three.slice(0, 2),
      headers: { cookie: someone.cookie },
    });
    expect(two.status).toBe(200);
  });

  it("AC7 — a value outside a setting's range is the nearest one inside it, never no ceiling", async () => {
    const user = await asUser(app);
    await setSetting("realtime_max_connections_per_user", 0);
    expect((await stream(app, user)).status).toBe(200);
    expect((await stream(app, user)).status).toBe(429);
    await setSetting("realtime_max_connections_per_user", -4);
    expect((await stream(app, user)).status).toBe(429);
    expect(await counted(user.id)).toBe(1);
  });

  it("AC8 — a process at its ceiling answers 503 realtime.unavailable with Retry-After, to anybody, and the health endpoint still answers", async () => {
    await setSetting("realtime_max_connections_per_process", 2);
    const [first, second, third] = [await asUser(app), await asUser(app), await asUser(app)];
    expect((await stream(app, first)).status).toBe(200);
    // Somebody not signed in holds a place of the process too.
    const guest = await openSse(app, { topics: [board()] });
    expect(guest.status).toBe(200);
    await guest.nextEvent();

    const refused = await stream(app, second);
    expect(refused.status).toBe(503);
    expect((await errorOf(refused)).key).toBe("realtime.unavailable");
    const wait = Number(refused.headers.get("retry-after"));
    expect(wait).toBeGreaterThanOrEqual(1);
    expect(wait).toBeLessThanOrEqual(5);
    const socket = await handshakeWs(app, { headers: { cookie: third.cookie } });
    expect(socket.status).toBe(503);
    expect((await openSse(app, { topics: [board()] })).status).toBe(503);
    // Nothing was counted for a person the process had no room for.
    expect(await counted(second.id)).toBe(0);
    expect(await counted(third.id)).toBe(0);
    expect(app.realtimeHub.stats().connections).toBe(2);
    expect(lastHour().refusedPerProcess).toBe(3);

    // The process is full of streams, not unwell.
    const health = await fetch(`${await baseUrl(app)}/health`);
    expect(health.status).toBe(200);
    // And the other process has room: the ceiling is each one's own.
    expect((await stream(other, second)).status).toBe(200);
    expect(await counted(second.id)).toBe(1);
  });

  it("opening is limited to ten a minute per address for nobody signed in, and a person at that address is counted apart", async () => {
    const topic = board();
    const from = "127.77.0.9";
    for (let index = 0; index < 10; index += 1) {
      const guest = await openSse(app, { topics: [topic], localAddress: from });
      expect(guest.status, `guest ${index + 1}`).toBe(200);
      await guest.close();
    }
    const eleventh = await openSse(app, { topics: [topic], localAddress: from });
    expect(eleventh.status).toBe(429);
    expect((await errorOf(eleventh)).key).toBe("error.rate_limited");
    // Counted by the person, not by the address they share with the guests.
    const user = await asUser(app);
    const person = await openSse(app, {
      topics: [answerFor(user.id)],
      headers: { cookie: user.cookie },
      localAddress: from,
    });
    expect(person.status).toBe(200);
    // And a guest elsewhere has an allowance of their own.
    expect((await openSse(app, { topics: [topic], localAddress: "127.77.0.10" })).status).toBe(200);
  });

  it("a connection lives no longer than realtime_max_connection_minutes, whatever its session says, and a guest's ends too", async () => {
    // The rule: the earlier of the token's end and the instance's maximum.
    const settings = { maxConnectionMs: 60 * 60_000 };
    expect(connectionEndsAt(null, settings, 1_000)).toBe(1_000 + 60 * 60_000);
    expect(connectionEndsAt(5_000, settings, 1_000)).toBe(5_000);
    expect(connectionEndsAt(9_999_999_999, settings, 1_000)).toBe(1_000 + 60 * 60_000);

    // And it is what an open connection is held to: nobody's connection is endless.
    await setSetting("realtime_max_connection_minutes", 2);
    const before = Date.now();
    const guest = await openSse(app, { topics: [board()] });
    await guest.nextEvent();
    const [connection] = app.realtimeHub.openConnections();
    expect(connection!.options.expiresAt).toBeGreaterThanOrEqual(before + 120_000);
    expect(connection!.options.expiresAt).toBeLessThanOrEqual(Date.now() + 120_000);
  });
});
