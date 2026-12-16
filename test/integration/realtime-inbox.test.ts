import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { WebSocket } from "ws";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

// Not a double: the real factory, counted. AC8 is a number of connections to
// Redis, and what the hub says of itself is not a measurement of it. Every
// connection this process opens is made here, so the count is the instrument.
const made = vi.hoisted(() => ({ connections: 0 }));
vi.mock("../../src/lib/queue/connection.js", async (original) => {
  const real = await original<typeof import("../../src/lib/queue/connection.js")>();
  return {
    ...real,
    createRedisConnection: () => {
      made.connections += 1;
      return real.createRedisConnection();
    },
  };
});

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asUser } = await import("../helpers/actors.js");
const { setFeature } = await import("../helpers/features.js");
const { baseUrl, closeSockets, closeStreams, handshakeWs, openSse, openWs } =
  await import("../helpers/realtime.js");
const { inboxProvider } =
  await import("../../src/services/notifications/providers/inbox.provider.js");
const { INBOX_STREAM, inboxTopic } = await import("../../src/services/notifications/inbox-kind.js");
const { resetRealtimeLossesForTests } = await import("../../src/services/realtime/api.js");

/**
 * The inbox on the real-time layer (M81 T81.5).
 *
 * The app is the whole one, not a probe's: `kernel.inbox` is the kernel's own
 * kind, and the thing under test is that the provider every notification goes
 * through says the row on it. The old route's own test
 * (`me-dashboard.test.ts`, "pushes a live notification over the WebSocket
 * stream") stays as it was and is the other half of AC6.
 */

const deliver = (userId: string, title: string, data?: Record<string, unknown>) =>
  inboxProvider.send(
    {},
    { shape: "inbox", to: userId, title, body: `${title} body`, ...(data ? { data } : {}) },
  );

describe("the inbox as a stream kind (M81 T81.5)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await Promise.all([closeSockets(), closeStreams()]);
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase();
    await setFeature("realtime", true);
    resetRealtimeLossesForTests();
  });
  afterEach(async () => {
    await Promise.all([closeSockets(), closeStreams()]);
  });

  /** A socket on the old route, collecting the frames it is sent as they are. */
  const oldRoute = async (cookie: string) => {
    const base = (await baseUrl(app)).replace(/^http/, "ws");
    const socket = new WebSocket(`${base}/me/notifications/stream`, { headers: { cookie } });
    const frames: string[] = [];
    socket.on("message", (raw: Buffer) => frames.push(raw.toString("utf8")));
    socket.on("error", () => {});
    await new Promise<void>((resolve, reject) => {
      socket.once("open", () => resolve());
      socket.once("error", reject);
    });
    return { socket, frames };
  };
  const settle = (ms = 250) => new Promise((resolve) => setTimeout(resolve, ms));
  const until = async (ready: () => boolean, what: string) => {
    const deadline = Date.now() + 4_000;
    while (!ready()) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
      await settle(20);
    }
  };

  it("declares kernel.inbox as the kernel's kind, read by its owner, kept a day at most", () => {
    expect(INBOX_STREAM).toMatchObject({
      key: "kernel.inbox",
      audience: { type: "owner" },
      terminal: [],
      retention: { ttlSeconds: 86_400 },
    });
    expect(Object.keys(INBOX_STREAM.events).sort()).toEqual(["notification", "read"]);
  });

  it("🔒 AC6 — a notification delivered to a person's inbox reaches their subscriber and the old route, and not another person's", async () => {
    const user = await asUser(app);
    const other = await asUser(app);
    const topic = inboxTopic(user.id)!;
    expect(topic).toBe(`kernel.inbox:${user.id}`);

    const mine = await openWs(app, { headers: { cookie: user.cookie } });
    await mine.next();
    mine.send({ op: "subscribe", topics: [topic] });
    expect(await mine.next()).toMatchObject({ type: "rt.subscribed", topics: [{ topic }] });

    // Another person: refused the topic by name, and reading their own.
    const theirs = await openWs(app, { headers: { cookie: other.cookie } });
    await theirs.next();
    theirs.send({ op: "subscribe", topics: [topic, inboxTopic(other.id)!] });
    expect(await theirs.next()).toMatchObject({
      type: "rt.subscribed",
      topics: [{ topic: inboxTopic(other.id) }],
    });
    expect(await theirs.next()).toEqual({ type: "rt.denied", topic });

    const old = await oldRoute(user.cookie);
    const oldOther = await oldRoute(other.cookie);
    await settle();

    await deliver(user.id, "Your case moved", { caseId: "case_1", customerName: "Jane Bianchi" });
    const row = await prisma.userNotification.findFirstOrThrow({ where: { userId: user.id } });

    // The row as the feed lists it, and nothing the provider did not keep.
    const expected = {
      id: row.id,
      kind: "system",
      title: "Your case moved",
      body: "Your case moved body",
      data: { caseId: "case_1" },
      createdAt: row.createdAt.toISOString(),
    };
    expect(await mine.next()).toMatchObject({
      type: "event",
      name: "notification",
      topic,
      offset: 1,
      data: { ...expected, read: false },
    });

    // The old route: the frame it sent before this task, key for key.
    await until(() => old.frames.length > 0, "the old route's frame");
    expect(JSON.parse(old.frames[0]!)).toEqual(expected);

    await settle();
    expect(theirs.frames.filter((frame) => frame.type === "event")).toEqual([]);
    expect(oldOther.frames).toEqual([]);
    expect(old.frames).toHaveLength(1);
    old.socket.terminate();
    oldOther.socket.terminate();
  });

  it("AC7 — a person who was away for three notifications receives the three when they come back with their cursor", async () => {
    const user = await asUser(app);
    const topic = inboxTopic(user.id)!;
    const first = await openSse(app, { topics: [topic], headers: { cookie: user.cookie } });
    await first.nextEvent();
    await deliver(user.id, "before leaving");
    expect(await first.nextEvent()).toMatchObject({ event: "notification" });
    const cursor = first.lastId()!;
    await first.close();

    for (const title of ["one", "two", "three"]) await deliver(user.id, title);

    const back = await openSse(app, {
      topics: [topic],
      headers: { cookie: user.cookie },
      lastEventId: cursor,
    });
    await back.nextEvent();
    const missed = [await back.nextEvent(), await back.nextEvent(), await back.nextEvent()];
    expect(missed.map((event) => (event.data as { data: { title: string } }).data.title)).toEqual([
      "one",
      "two",
      "three",
    ]);
    expect(missed.map((event) => (event.data as { offset: number }).offset)).toEqual([2, 3, 4]);

    // The same on a socket, with the cursor in the frame.
    const socket = await openWs(app, { headers: { cookie: user.cookie } });
    await socket.next();
    socket.send({ op: "subscribe", topics: [topic], cursor });
    await socket.nextOf("rt.subscribed");
    const again = [await socket.next(), await socket.next(), await socket.next()];
    expect(again.map((frame) => (frame.data as { title: string }).title)).toEqual([
      "one",
      "two",
      "three",
    ]);

    // The old route could not: it starts at the moment of connecting.
    const old = await oldRoute(user.cookie);
    await settle();
    expect(old.frames).toEqual([]);
    old.socket.terminate();
  });

  it("marking rows read is said on the topic, and the old route is not sent a frame it never knew", async () => {
    const user = await asUser(app);
    const topic = inboxTopic(user.id)!;
    await deliver(user.id, "one");
    await deliver(user.id, "two");
    const rows = await prisma.userNotification.findMany({ where: { userId: user.id } });
    const socket = await openWs(app, { headers: { cookie: user.cookie } });
    await socket.next();
    socket.send({ op: "subscribe", topics: [topic] });
    await socket.nextOf("rt.subscribed");
    await socket.next();
    await socket.next();
    const old = await oldRoute(user.cookie);
    await settle();

    const some = await app.inject({
      method: "POST",
      url: "/me/notifications/read",
      headers: { cookie: user.cookie },
      payload: { ids: [rows[0]!.id] },
    });
    expect(some.statusCode).toBe(200);
    expect(await socket.next()).toMatchObject({
      name: "read",
      data: { all: false, ids: [rows[0]!.id] },
    });
    expect(
      (await prisma.userNotification.findUniqueOrThrow({ where: { id: rows[0]!.id } })).readAt,
    ).not.toBeNull();

    const all = await app.inject({
      method: "POST",
      url: "/me/notifications/read",
      headers: { cookie: user.cookie },
      payload: {},
    });
    expect(all.statusCode).toBe(200);
    expect(await socket.next()).toMatchObject({ name: "read", data: { all: true } });
    expect(await prisma.userNotification.count({ where: { userId: user.id, readAt: null } })).toBe(
      0,
    );

    await settle();
    expect(old.frames).toEqual([]);
    old.socket.terminate();
  });

  it("🔒 the old route refuses a browser's handshake from an origin that is not allowed, and accepts ours", async () => {
    const user = await asUser(app);
    const foreign = await handshakeWs(app, {
      path: "/me/notifications/stream",
      headers: { cookie: user.cookie },
      origin: "https://elsewhere.example",
    });
    expect(foreign.status).toBe(403);
    expect(JSON.parse((foreign as { body: string }).body).error.key).toBe(
      "auth.origin_not_allowed",
    );
    const ours = await handshakeWs(app, {
      path: "/me/notifications/stream",
      headers: { cookie: user.cookie },
      origin: new URL(app.config.PUBLIC_APP_URL).origin,
    });
    expect(ours.status).toBe(101);
    // Nobody is still 401, before anything else is said.
    expect((await handshakeWs(app, { path: "/me/notifications/stream" })).status).toBe(401);
  });

  it("T81.4 — the old route is counted among a person's connections: a sixth socket is 429 before the upgrade, and so is a stream", async () => {
    const user = await asUser(app);
    for (let index = 0; index < 5; index += 1) {
      const socket = await handshakeWs(app, {
        path: "/me/notifications/stream",
        headers: { cookie: user.cookie },
      });
      expect(socket.status).toBe(101);
    }
    await until(() => app.realtimeHub.stats().connections === 5, "five sockets in the hub");
    const sixth = await handshakeWs(app, {
      path: "/me/notifications/stream",
      headers: { cookie: user.cookie },
    });
    expect(sixth.status).toBe(429);
    expect(JSON.parse((sixth as { body: string }).body).error.key).toBe(
      "realtime.too_many_connections",
    );
    // One count for the person, whichever door: the new routes are full too.
    const stream = await openSse(app, {
      topics: [inboxTopic(user.id)!],
      headers: { cookie: user.cookie },
    });
    expect(stream.status).toBe(429);
    expect(app.realtimeHub.stats().connections).toBe(5);
  });

  it("a delivery is not failed by a stream that cannot carry it: the layer off, or a row past the event's bound", async () => {
    const user = await asUser(app);
    await setFeature("realtime", false);
    resetRealtimeLossesForTests();
    await expect(deliver(user.id, "while off")).resolves.toBeUndefined();
    await setFeature("realtime", true);
    resetRealtimeLossesForTests();
    await expect(deliver(user.id, "x".repeat(2_000))).resolves.toBeUndefined();
    expect(await prisma.userNotification.count({ where: { userId: user.id } })).toBe(2);
  });

  it("AC8 — five hundred sockets on the old route: the process holds two real-time Redis connections", async () => {
    // Five hundred people, a socket each: the route's limit on opening is per
    // person, and one person's five hundred would be one topic, not five hundred.
    await prisma.user.createMany({
      data: Array.from({ length: 500 }, (_, n) => ({
        id: `inbox-ac8-${n}`,
        email: `inbox-ac8-${n}@example.test`,
        role: "CUSTOMER" as const,
        emailVerifiedAt: new Date(),
      })),
    });
    const people = Array.from({ length: 500 }, (_, n) => `inbox-ac8-${n}`);
    const base = (await baseUrl(app)).replace(/^http/, "ws");
    // The hub's two are up before the count starts, or after it: either way no more.
    const before = made.connections;
    const sockets: WebSocket[] = [];
    const received = new Map<string, number>();
    for (let batch = 0; batch < 10; batch += 1) {
      await Promise.all(
        people.slice(batch * 50, batch * 50 + 50).map(async (userId, n) => {
          const socket = new WebSocket(`${base}/me/notifications/stream`, {
            headers: { cookie: `access_token=${app.jwt.sign({ userId })}` },
            // The old route is hidden from the document, so its limit on opening
            // is the address's (a hundred a minute). Each socket comes from its
            // own loopback address, as five hundred people's would from theirs.
            localAddress: `127.0.${batch + 1}.${n + 1}`,
          });
          socket.on("message", () => received.set(userId, (received.get(userId) ?? 0) + 1));
          socket.on("error", () => {});
          sockets.push(socket);
          await new Promise<void>((resolve, reject) => {
            socket.once("open", () => resolve());
            socket.once("error", reject);
          });
        }),
      );
    }
    try {
      await until(() => app.realtimeHub.stats().topics === 500, "500 topics in the hub");
      expect(made.connections - before).toBeLessThanOrEqual(2);
      expect(app.realtimeHub.stats()).toMatchObject({
        connections: 500,
        topics: 500,
        redisConnections: 2,
      });
      // And they are served, each its own: the first, one in the middle, the last.
      for (const userId of [people[0]!, people[250]!, people[499]!]) {
        await deliver(userId, "to one of five hundred");
      }
      await until(() => received.size === 3, "three frames");
      expect([...received.entries()].sort()).toEqual(
        [people[0]!, people[250]!, people[499]!].map((userId) => [userId, 1]).sort(),
      );
      expect(made.connections - before).toBeLessThanOrEqual(2);
    } finally {
      for (const socket of sockets) socket.terminate();
    }
    await until(() => app.realtimeHub.stats().connections === 0, "the hub to let go");
  }, 60_000);
});
