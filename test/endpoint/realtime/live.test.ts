import { Redis } from "ioredis";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

// A handler that enqueues is given a double. Redis itself is real: a live
// event is a Redis PUBLISH, and a double of it would test the double.
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { resetDatabase } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { setFeature } = await import("../../helpers/features.js");
const { closeSockets, closeStreams, decodeId, openSse, openWs } =
  await import("../../helpers/realtime.js");
const { runInComposition } = await import("../../../src/modules/composed.js");
const { composeUnits } = await import("../../../src/modules/composition.js");
const { defineModule } = await import("../../../src/modules/define.js");
const { selectModules } = await import("../../../src/modules/selection.js");
const { defineStreamKind } = await import("../../../src/services/realtime/define.js");
const { realtimeApi, realtimeLosses, resetRealtimeLossesForTests } =
  await import("../../../src/services/realtime/api.js");
const { encodeConnectionCursor } = await import("../../../src/services/realtime/cursor.js");
const { liveChannel, logKey, metaKey, stopKey } =
  await import("../../../src/services/realtime/keys.js");
const { lastHour } = await import("../../../src/services/realtime/stats.js");

/**
 * A live kind (#181 B4, D-011 §6): said to whoever reads the topic now, kept
 * nowhere.
 *
 * ## What this file is for
 *
 * A live event is the one thing on this layer that is lost on purpose, and the
 * ways that goes wrong are each quiet: an event written to the log anyway is
 * replayed to a reader who comes back, and a "typing" shows minutes late; a
 * live topic in a connection's cursor makes a reader resume a place that
 * never existed; a live event queued behind a slow reader's backlog disconnects
 * that reader for something it was allowed to miss. So the cases hold a live
 * topic to what reaches the store (nothing but a PUBLISH), to what a cursor
 * says (nothing of it), and to what a slow reader loses (live events, never
 * its connection).
 */

const DATA = (properties: Record<string, unknown> = {}) => ({
  type: "object",
  additionalProperties: false,
  properties,
});

/** Who is typing in a person's own thread: the topic's id is the person's. */
const typingKind = defineStreamKind({
  key: "probe_live.typing",
  since: "1.2.0",
  description: "Who is typing, now.",
  audience: { type: "owner" },
  events: {
    typing: DATA({ on: { type: "boolean" }, pad: { type: "string", maxLength: 8000 } }),
  },
  delivery: "live",
});

/** The same thread's messages: logged, read beside the live topic on one connection. */
const threadKind = defineStreamKind({
  key: "probe_live.thread",
  since: "1.2.0",
  description: "A person's thread.",
  audience: { type: "owner" },
  events: { said: DATA({ text: { type: "string", maxLength: 200 } }) },
  terminal: [],
  retention: { maxEvents: 100, ttlSeconds: 120 },
  slowConsumer: "disconnect",
});

const probeLiveModule = defineModule({
  id: "probe_live",
  label: "Probe live",
  description: "Declares a live kind beside a logged one, for the live delivery's tests.",
  dependsOn: [],
  contributes: { streamKinds: [typingKind, threadKind] },
});
const COMPOSITION = composeUnits(selectModules([probeLiveModule]).units);
const inProbe = <T>(work: () => T): T => runInComposition(COMPOSITION, work);
const publish = (topic: string, name: string, data: unknown) =>
  inProbe(() => realtimeApi.publish(topic, { name, data }, { strict: true }));

describe("GET /realtime/sse — a live kind's topic: said to whoever reads now, kept nowhere", () => {
  let app: FastifyInstance;
  let redis: Redis;

  beforeAll(async () => {
    app = await buildApp({ modules: [probeLiveModule] });
    await app.ready();
    redis = new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: null });
  });
  afterAll(async () => {
    await Promise.all([closeSockets(), closeStreams()]);
    await redis.quit();
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase();
    await setFeature("realtime", true);
    resetRealtimeLossesForTests();
    app.realtimeHub.limits = null;
  });
  afterEach(async () => {
    await Promise.all([closeSockets(), closeStreams()]);
  });

  const topicsOf = (userId: string) => ({
    typing: realtimeApi.topic(typingKind, userId),
    thread: realtimeApi.topic(threadKind, userId),
  });

  it("L1 — a reader is handed a live event with offset 0, and its cursor still names only the logged topic", async () => {
    const user = await asUser(app);
    const { typing, thread } = topicsOf(user.id);
    const stream = await openSse(app, {
      topics: [thread, typing],
      headers: { cookie: user.cookie },
    });
    expect(stream.status).toBe(200);
    const subscribed = await stream.nextEvent();
    expect(subscribed.data).toEqual({
      topics: [
        { topic: thread, cursor: ":0", closed: false },
        { topic: typing, cursor: ":0", closed: false },
      ],
    });

    await publish(thread, "said", { text: "hello" });
    const said = await stream.nextEvent();
    expect(said.event).toBe("said");
    expect((said.data as { offset: number }).offset).toBe(1);

    await publish(typing, "typing", { on: true });
    const live = await stream.nextEvent();
    expect(live.event).toBe("typing");
    expect(live.data).toEqual({ topic: typing, offset: 0, data: { on: true } });
    // A live event moves no reader: the id is the one the logged event left.
    expect(live.id).toBe(said.id);
    expect(Object.keys(decodeId(live.id!))).toEqual([thread]);
  });

  it("🔴 L4 — a reader who comes back is handed none of what was said live, before or while it was away", async () => {
    const user = await asUser(app);
    const { typing, thread } = topicsOf(user.id);
    // Said to nobody: there is nobody to tell, and nothing keeps it.
    await publish(typing, "typing", { on: true });

    const first = await openSse(app, {
      topics: [thread, typing],
      headers: { cookie: user.cookie },
    });
    await first.nextEvent();
    await publish(thread, "said", { text: "one" });
    await first.nextEvent();
    const id = first.lastId()!;
    await first.close();
    await expect.poll(() => app.realtimeHub.stats().connections).toBe(0);

    // While it was away: one live event, one logged.
    await publish(typing, "typing", { on: false });
    await publish(thread, "said", { text: "two" });

    const back = await openSse(app, {
      topics: [thread, typing],
      headers: { cookie: user.cookie },
      lastEventId: id,
    });
    expect((await back.nextEvent()).event).toBe("rt.subscribed");
    const missed = await back.nextEvent();
    expect(missed.event).toBe("said");
    expect(missed.data).toMatchObject({ topic: thread, offset: 2, data: { text: "two" } });
    // Nothing else waits: the next event is the next one said.
    await publish(typing, "typing", { on: true });
    expect(await back.nextEvent()).toMatchObject({ event: "typing", data: { offset: 0 } });
  });

  it("🔴 L5 — a reader that stops reading loses live events and keeps its connection", async () => {
    const user = await asUser(app);
    const { typing } = topicsOf(user.id);
    app.realtimeHub.limits = { maxEvents: 50, maxBytes: 128 * 1024 };
    const stream = await openSse(app, {
      topics: [typing],
      headers: { cookie: user.cookie },
      stalled: true,
    });
    expect(stream.status).toBe(200);
    await expect.poll(() => app.realtimeHub.stats().connections).toBe(1);
    const connection = app.realtimeHub.openConnections()[0]!;
    const lagging = lastHour().laggingDisconnects;

    // Far more than the socket's buffers hold; the reader takes none of it.
    const pad = "x".repeat(7_000);
    for (let index = 0; index < 4_000 && connection.queue.dropped < 50; index += 1) {
      await publish(typing, "typing", { on: true, pad });
    }
    // Every live event past what the socket took was dropped on arrival.
    await expect.poll(() => connection.queue.dropped).toBeGreaterThanOrEqual(50);
    expect(connection.closed).toBe(false);
    expect(connection.queue.queuedEvents).toBe(0);
    expect(connection.queue.peakBytes).toBe(0);
    expect(lastHour().laggingDisconnects).toBe(lagging);
    expect(app.realtimeHub.stats().connections).toBe(1);
  }, 30_000);

  it("L6 — the hub listens on a live topic's channel while somebody here reads it, and lets go after", async () => {
    const user = await asUser(app);
    const { typing } = topicsOf(user.id);
    const listeners = async () => {
      const [, count] = (await redis.pubsub("NUMSUB", liveChannel(typing))) as [string, number];
      return Number(count);
    };
    const one = await openSse(app, { topics: [typing], headers: { cookie: user.cookie } });
    const two = await openSse(app, { topics: [typing], headers: { cookie: user.cookie } });
    await one.nextEvent();
    await two.nextEvent();
    // One subscriber connection for the process, however many read the topic.
    expect(await listeners()).toBe(1);
    await publish(typing, "typing", { on: true });
    expect((await one.nextEvent()).event).toBe("typing");
    expect((await two.nextEvent()).event).toBe("typing");

    await Promise.all([one.close(), two.close()]);
    await expect.poll(() => app.realtimeHub.stats().topics).toBe(0);
    await expect.poll(listeners).toBe(0);
  });

  it("🔒 L7 — a live event is held to its schema, and a writer and a stop are refused for it", async () => {
    const user = await asUser(app);
    const { typing } = topicsOf(user.id);
    await expect(publish(typing, "typing", { on: "yes" })).rejects.toMatchObject({
      messageKey: "realtime.invalid_event",
    });
    await expect(publish(typing, "gone", {})).rejects.toMatchObject({
      messageKey: "realtime.unknown_event",
    });
    expect(() => inProbe(() => realtimeApi.writer(typing))).toThrow(
      expect.objectContaining({ messageKey: "realtime.live_kind_not_readable" }),
    );
    await expect(inProbe(() => realtimeApi.requestStop(typing))).rejects.toMatchObject({
      messageKey: "realtime.live_kind_not_readable",
    });
    expect(await redis.exists(stopKey(typing))).toBe(0);
  });

  it("L8 — with the layer off a live publish is offset 0 and counted lost, and a strict one is refused", async () => {
    const user = await asUser(app);
    const { typing } = topicsOf(user.id);
    await setFeature("realtime", false);
    resetRealtimeLossesForTests();
    expect(
      await inProbe(() => realtimeApi.publish(typing, { name: "typing", data: { on: true } })),
    ).toEqual({ offset: 0, epoch: "" });
    expect(realtimeLosses().featureOff).toBe(1);
    await expect(publish(typing, "typing", { on: true })).rejects.toMatchObject({
      messageKey: "realtime.unavailable",
    });
  });

  describe("GET /realtime/ws — a live kind's topic over a socket", () => {
    it("L2 — a socket is told a live topic's cursor is :0 whatever it sent, and its frames carry offset 0", async () => {
      const user = await asUser(app);
      const { typing, thread } = topicsOf(user.id);
      const socket = await openWs(app, { headers: { cookie: user.cookie } });
      expect(await socket.next()).toEqual({ type: "rt.subscribed", topics: [] });
      // A cursor for a live topic names no place: it is not continued.
      const sent = encodeConnectionCursor(new Map([[typing, { epoch: "abc", offset: 5 }]]));
      socket.send({ op: "subscribe", topics: [typing, thread], cursor: sent });
      expect(await socket.next()).toEqual({
        type: "rt.subscribed",
        topics: [
          { topic: typing, cursor: ":0", closed: false },
          { topic: thread, cursor: ":0", closed: false },
        ],
      });

      await publish(typing, "typing", { on: false });
      const frame = await socket.next();
      expect(frame).toMatchObject({ type: "event", topic: typing, name: "typing", offset: 0 });
      expect(frame.data).toEqual({ on: false });
      expect(decodeId(frame.cursor as string)).toEqual({ [thread]: ":0" });
    });

    it("🔴 L9 — a live event said the moment rt.subscribed arrives reaches the reader, whatever the order of its topics", async () => {
      const user = await asUser(app);
      const { typing, thread } = topicsOf(user.id);
      for (const order of [
        [thread, typing],
        [typing, thread],
      ]) {
        const socket = await openWs(app, { headers: { cookie: user.cookie } });
        await socket.next();
        socket.send({ op: "subscribe", topics: order });
        expect((await socket.next()).type).toBe("rt.subscribed");
        // The reader was told it reads the topic: from here on, it is told what is said.
        await publish(typing, "typing", { on: true });
        expect(await socket.nextOf("event", 1_000)).toMatchObject({ topic: typing, offset: 0 });
        await socket.close();
      }
    });
  });

  describe("GET /realtime/topics/{topic}/events — a live kind's topic has nothing to read", () => {
    it("🔴 L3 — a live publish writes nothing to the store, and the read API and the HTTP read refuse the topic", async () => {
      const user = await asUser(app);
      const { typing } = topicsOf(user.id);
      expect(await publish(typing, "typing", { on: true })).toEqual({ offset: 0, epoch: "" });
      expect(await redis.exists(logKey(typing), metaKey(typing), stopKey(typing))).toBe(0);

      await expect(inProbe(() => realtimeApi.read(typing))).rejects.toMatchObject({
        messageKey: "realtime.live_kind_not_readable",
      });
      const res = await app.inject({
        method: "GET",
        url: `/realtime/topics/${typing}/events`,
        headers: { cookie: user.cookie },
      });
      expectError(res, 400, "BAD_REQUEST");
      expect((res.json() as { error: { key: string } }).error.key).toBe(
        "realtime.live_kind_not_readable",
      );
    });
  });
});
