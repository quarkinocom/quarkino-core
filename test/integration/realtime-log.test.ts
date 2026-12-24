import { createServer, type Server } from "node:net";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runInComposition, type Composition } from "../../src/modules/composed.js";
import { composeUnits } from "../../src/modules/composition.js";
import { defineModule } from "../../src/modules/define.js";
import { selectModules } from "../../src/modules/selection.js";
import {
  MAX_EVENT_BYTES,
  realtimeApi,
  realtimeLosses,
  resetRealtimeLossesForTests,
} from "../../src/services/realtime/api.js";
import { defineStreamKind } from "../../src/services/realtime/define.js";
import { logKey, metaKey, stopKey, wakeChannel } from "../../src/services/realtime/keys.js";
import { appendEvent, setRealtimeRedisForTests } from "../../src/services/realtime/log.js";
import { setFeature } from "../helpers/features.js";
import { resetDatabase } from "../helpers/db.js";

/**
 * A topic's log on a real Redis (M81 T81.2).
 *
 * The log is what makes a reader's return possible, and every property it
 * promises is a property of the store's behaviour: an offset nobody else was
 * given, a cap that trims, keys that expire. So nothing here is a double. The
 * unreachable store is a real client pointed at a port that is closed.
 */

const DATA = (properties: Record<string, unknown> = {}) => ({
  type: "object",
  additionalProperties: false,
  properties,
});
const TEXT = DATA({ text: { type: "string", maxLength: 40_000 } });

const answer = defineStreamKind({
  key: "probe_log.answer",
  since: "1.2.0",
  description: "An answer, in pieces.",
  audience: { type: "owner" },
  events: { delta: TEXT, done: DATA() },
  terminal: ["done"],
  retention: { maxEvents: 1000, ttlSeconds: 60 },
  slowConsumer: "disconnect",
});
const small = defineStreamKind({
  ...answer,
  key: "probe_log.small",
  retention: { maxEvents: 5, ttlSeconds: 60 },
});
const brief = defineStreamKind({
  ...answer,
  key: "probe_log.brief",
  retention: { maxEvents: 100, ttlSeconds: 10 },
});
const gated = defineStreamKind({ ...answer, key: "probe_log.gated", feature: "probe_log_live" });

const probe = defineModule({
  id: "probe_log",
  label: "Probe log",
  description: "Declares stream kinds for the log's tests.",
  dependsOn: [],
  contributes: { streamKinds: [answer, small, brief, gated] },
});
const COMPOSITION: Composition = composeUnits(selectModules([probe]).units);
const here = <T>(fn: () => T): T => runInComposition(COMPOSITION, fn);

const keyOf = (error: unknown) => (error as { messageKey?: string }).messageKey;
const refusalOf = (work: Promise<unknown>) =>
  work.then(
    () => "resolved",
    (error: unknown) => keyOf(error),
  );

let run = 0;
/** A topic nobody else in this file, or in another worker on this Redis, writes. */
const fresh = (kind = answer) =>
  realtimeApi.topic(kind, `t${process.pid}x${Date.now().toString(36)}x${(run += 1)}`);

const publish = (topic: string, text: string) =>
  here(() => realtimeApi.publish(topic, { name: "delta", data: { text } }));

/** A port nothing is listening on: proved by binding it and letting it go. */
async function closedPort(): Promise<number> {
  const server: Server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

describe("the real-time log (T81.2)", () => {
  let redis: Redis;
  let second: Redis;

  beforeAll(async () => {
    redis = new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: null });
    second = new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: null });
    await redis.ping();
    await resetDatabase();
    await setFeature("realtime", true);
  });
  afterAll(async () => {
    setRealtimeRedisForTests(null);
    await Promise.all([redis.quit(), second.quit()]);
  });
  beforeEach(() => {
    setRealtimeRedisForTests(redis);
    resetRealtimeLossesForTests();
  });

  it("AC1 — three publishes are offsets 1, 2, 3 of one epoch, and the cursor is the last", async () => {
    const topic = fresh();
    const published = [
      await publish(topic, "a"),
      await publish(topic, "b"),
      await publish(topic, "c"),
    ];
    expect(published.map((event) => event.offset)).toEqual([1, 2, 3]);
    const epoch = published[0]!.epoch;
    expect(epoch).toMatch(/^[0-9a-f]{12}$/);
    expect(new Set(published.map((event) => event.epoch)).size).toBe(1);

    const read = await here(() => realtimeApi.read(topic));
    expect(read.events).toEqual([
      { name: "delta", offset: 1, data: { text: "a" } },
      { name: "delta", offset: 2, data: { text: "b" } },
      { name: "delta", offset: 3, data: { text: "c" } },
    ]);
    expect(read).toMatchObject({ cursor: `${epoch}:3`, reset: false, closed: false });
  });

  it("AC2 — a read after a cursor answers only what follows it", async () => {
    const topic = fresh();
    const { epoch } = await publish(topic, "a");
    await publish(topic, "b");
    await publish(topic, "c");

    const read = await here(() => realtimeApi.read(topic, { after: `${epoch}:1` }));
    expect(read.events.map((event) => event.offset)).toEqual([2, 3]);
    expect(read).toMatchObject({ cursor: `${epoch}:3`, reset: false });

    // A reader that has everything is told nothing, and stays where it is.
    const again = await here(() => realtimeApi.read(topic, { after: read.cursor }));
    expect(again).toMatchObject({ events: [], cursor: `${epoch}:3`, reset: false });

    // And `limit` bounds one read; the cursor it answers continues it.
    const first = await here(() => realtimeApi.read(topic, { limit: 2 }));
    expect(first.events.map((event) => event.offset)).toEqual([1, 2]);
    expect(first.cursor).toBe(`${epoch}:2`);
  });

  it("🔒 forget — events taken out by offset are never read again; every cursor still holds, and the offsets go on", async () => {
    const topic = fresh();
    const { epoch } = await publish(topic, "a");
    await publish(topic, "secret");
    await publish(topic, "c");

    expect(await here(() => realtimeApi.forget(topic, [2, 99]))).toBe(1);
    const all = await here(() => realtimeApi.read(topic));
    expect(all.events.map((event) => event.offset)).toEqual([1, 3]);
    expect(JSON.stringify(all.events)).not.toContain("secret");
    // A reader holding 1 goes on to 3 without a reset; one holding 2 too.
    for (const after of [`${epoch}:1`, `${epoch}:2`]) {
      const read = await here(() => realtimeApi.read(topic, { after }));
      expect(read).toMatchObject({ reset: false, cursor: `${epoch}:3` });
      expect(read.events.map((event) => event.offset)).toEqual([3]);
    }
    // The head did not move back: the next event is 4, of the same log.
    expect(await publish(topic, "d")).toEqual({ offset: 4, epoch });

    // Taking out the oldest is a trim: a reader behind it is told reset, as AC4
    // says, and reloads; it is never handed a silent gap at the start.
    await here(() => realtimeApi.forget(topic, [1]));
    expect((await here(() => realtimeApi.read(topic, { after: `${epoch}:0` }))).reset).toBe(true);

    // Whatever the switches say: the log may hold what was said before.
    await setFeature("realtime", false);
    resetRealtimeLossesForTests();
    try {
      expect(await here(() => realtimeApi.forget(topic, [3]))).toBe(1);
    } finally {
      await setFeature("realtime", true);
      resetRealtimeLossesForTests();
    }
    expect((await here(() => realtimeApi.read(topic))).events.map((e) => e.offset)).toEqual([4]);
    expect(await here(() => realtimeApi.forget(topic, []))).toBe(0);
  });

  it("AC3 — a cursor of a log that is gone is answered reset, with the new log from its start", async () => {
    const topic = fresh();
    const old = await publish(topic, "a");
    await publish(topic, "b");
    await redis.del(logKey(topic), metaKey(topic));

    // Gone, and nothing new yet: the reader is told, and has nothing to go on from.
    const lost = await here(() => realtimeApi.read(topic, { after: `${old.epoch}:2` }));
    expect(lost).toMatchObject({ events: [], cursor: ":0", reset: true });

    const renewed = await publish(topic, "c");
    expect(renewed.offset).toBe(1);
    expect(renewed.epoch).not.toBe(old.epoch);

    const read = await here(() => realtimeApi.read(topic, { after: `${old.epoch}:2` }));
    expect(read.reset).toBe(true);
    expect(read.events).toEqual([{ name: "delta", offset: 1, data: { text: "c" } }]);
    expect(read.cursor).toBe(`${renewed.epoch}:1`);

    // A reader that had read nothing lost nothing.
    expect((await here(() => realtimeApi.read(topic, { after: null }))).reset).toBe(false);
    // And a cursor that is not one names no place in any log.
    expect((await here(() => realtimeApi.read(topic, { after: "garbage" }))).reset).toBe(true);
  });

  it("AC4 — a capped log is trimmed, and a reader behind the trim is told reset, never handed a silent gap", async () => {
    const topic = fresh(small);
    // The cap is approximate: Redis trims a whole node at a time (100 entries
    // by default), so "5" holds until a node fills. 400 publishes fill several.
    for (let index = 1; index <= 400; index += 1) await publish(topic, String(index));
    const kept = await redis.xlen(logKey(topic));
    expect(kept).toBeLessThan(400);
    expect(kept).toBeLessThanOrEqual(5 + 100);

    const read = await here(() => realtimeApi.read(topic, { after: null, limit: 1000 }));
    expect(read.reset).toBe(true);
    expect(read.events).toHaveLength(kept);
    expect(read.events[0]!.offset).toBe(400 - kept + 1);
    expect(read.events.at(-1)!.offset).toBe(400);
    // No gap inside what is left.
    read.events.forEach((event, index) => {
      expect(event.offset).toBe(read.events[0]!.offset + index);
    });

    // A reader inside what is kept is not reset.
    const epoch = read.cursor.split(":")[0];
    const inside = await here(() => realtimeApi.read(topic, { after: `${epoch}:398` }));
    expect(inside).toMatchObject({ reset: false });
    expect(inside.events.map((event) => event.offset)).toEqual([399, 400]);
  });

  it("AC5 — a terminal event closes the topic: a later publish is refused, and a read says closed", async () => {
    const topic = fresh();
    await publish(topic, "a");
    const open = await here(() => realtimeApi.read(topic));
    expect(open.closed).toBe(false);

    const done = await here(() => realtimeApi.publish(topic, { name: "done", data: {} }));
    expect(done.offset).toBe(2);

    expect(await refusalOf(publish(topic, "late"))).toBe("realtime.topic_closed");
    expect(await redis.xlen(logKey(topic))).toBe(2);

    const read = await here(() => realtimeApi.read(topic));
    expect(read.events.map((event) => event.name)).toEqual(["delta", "done"]);
    expect(read.closed).toBe(true);
    // A reader that has not reached the end is not yet told it ended.
    expect((await here(() => realtimeApi.read(topic, { limit: 1 }))).closed).toBe(false);
  });

  it("🔒 AC6 — data off the schema, an undeclared name and an undeclared kind append nothing, each with its key", async () => {
    const topic = fresh();
    const attempts: [string, Promise<unknown>][] = [
      [
        "realtime.invalid_event",
        here(() => realtimeApi.publish(topic, { name: "delta", data: { text: 7 } })),
      ],
      [
        "realtime.invalid_event",
        here(() => realtimeApi.publish(topic, { name: "delta", data: { text: "a", html: "<b>" } })),
      ],
      [
        "realtime.unknown_event",
        here(() => realtimeApi.publish(topic, { name: "typing", data: {} })),
      ],
      [
        "realtime.unknown_kind",
        here(() => realtimeApi.publish("nobody.declared:1", { name: "delta", data: {} })),
      ],
      [
        "realtime.invalid_topic",
        here(() =>
          realtimeApi.publish("probe_log.answer:not a topic", { name: "delta", data: {} }),
        ),
      ],
      [
        "realtime.event_too_large",
        here(() =>
          realtimeApi.publish(topic, {
            name: "delta",
            data: { text: "x".repeat(MAX_EVENT_BYTES) },
          }),
        ),
      ],
    ];
    for (const [key, attempt] of attempts) expect(await refusalOf(attempt)).toBe(key);

    expect(await redis.exists(logKey(topic), metaKey(topic))).toBe(0);
    expect(await redis.exists(logKey("nobody.declared:1"))).toBe(0);
    expect(() => realtimeApi.topic(answer, "not a topic")).toThrow();
  });

  it("AC7 — fifty concurrent publishes over two connections are offsets 1 to 50, none twice, none missing", async () => {
    const topic = fresh();
    const offsets = await Promise.all(
      Array.from({ length: 50 }, (_unused, index) =>
        appendEvent(
          topic,
          { name: "delta", json: JSON.stringify({ text: String(index) }), terminal: false },
          answer.retention,
          index % 2 === 0 ? redis : second,
        ).then((appended) => appended.offset),
      ),
    );
    expect([...offsets].sort((a, b) => a - b)).toEqual(
      Array.from({ length: 50 }, (_unused, index) => index + 1),
    );
    const read = await here(() => realtimeApi.read(topic));
    expect(read.events.map((event) => event.offset)).toEqual(
      Array.from({ length: 50 }, (_unused, index) => index + 1),
    );
    expect(new Set(read.events.map((event) => (event.data as { text: string }).text)).size).toBe(
      50,
    );
  });

  it("AC8 — with the store unreachable a publish resolves with offset 0 and is counted; strict, it rejects", async () => {
    const dead = new Redis({
      port: await closedPort(),
      host: "127.0.0.1",
      connectTimeout: 150,
      maxRetriesPerRequest: 0,
      retryStrategy: () => null,
      enableOfflineQueue: false,
      lazyConnect: true,
    });
    dead.on("error", () => {});
    setRealtimeRedisForTests(dead);
    const topic = fresh();

    expect(await publish(topic, "a")).toEqual({ offset: 0, epoch: "" });
    expect(realtimeLosses().storeUnreachable).toBe(1);

    expect(
      await refusalOf(
        here(() =>
          realtimeApi.publish(topic, { name: "delta", data: { text: "a" } }, { strict: true }),
        ),
      ),
    ).toBe("realtime.unavailable");
    expect(realtimeLosses().storeUnreachable).toBe(2);

    // What is refused for its own sake is refused whatever the store's state.
    expect(
      await refusalOf(here(() => realtimeApi.publish(topic, { name: "typing", data: {} }))),
    ).toBe("realtime.unknown_event");
    // A read is a question: with nobody to ask, it is refused, not answered empty.
    expect(await refusalOf(here(() => realtimeApi.read(topic)))).toBe("realtime.unavailable");
    // A stop that cannot be written is not the caller's failure either.
    await expect(here(() => realtimeApi.requestStop(topic))).resolves.toBeUndefined();
    dead.disconnect();
  });

  it("AC8 — with the layer switched off nothing is published, and it is counted apart", async () => {
    const topic = fresh();
    await setFeature("realtime", false);
    resetRealtimeLossesForTests();
    try {
      expect(await publish(topic, "a")).toEqual({ offset: 0, epoch: "" });
      expect(realtimeLosses()).toEqual({ featureOff: 1, storeUnreachable: 0 });
      expect(await redis.exists(logKey(topic))).toBe(0);
    } finally {
      await setFeature("realtime", true);
      resetRealtimeLossesForTests();
    }
    expect((await publish(topic, "a")).offset).toBe(1);

    // A kind whose own feature nobody has switched on is off in the same way.
    const quiet = fresh(gated);
    expect(await publish(quiet, "a")).toEqual({ offset: 0, epoch: "" });
    expect(realtimeLosses().featureOff).toBe(1);
  });

  it("AC9 — eleven seconds after the last publish of a ten-second kind, neither key exists", async () => {
    const topic = fresh(brief);
    await publish(topic, "a");
    await here(() => realtimeApi.requestStop(topic, "enough"));
    for (const key of [logKey(topic), metaKey(topic), stopKey(topic)]) {
      const ttl = await redis.ttl(key);
      expect(ttl, key).toBeGreaterThan(0);
      expect(ttl, key).toBeLessThanOrEqual(10);
    }
    await new Promise((resolve) => setTimeout(resolve, 11_000));
    expect(await redis.exists(logKey(topic), metaKey(topic), stopKey(topic))).toBe(0);
  }, 20_000);

  it("a publish wakes whoever listens on the topic, after the event is in the log", async () => {
    const topic = fresh();
    const listener = redis.duplicate();
    const woken: { message: string; held: number }[] = [];
    await listener.subscribe(wakeChannel(topic));
    listener.on("message", (_channel, message) => {
      void redis.xlen(logKey(topic)).then((held) => woken.push({ message, held }));
    });
    await publish(topic, "a");
    await publish(topic, "b");
    await here(() => realtimeApi.requestStop(topic, "the reader left"));
    await expect.poll(() => woken.length).toBe(3);
    expect(woken.map((wake) => wake.message)).toEqual(["1", "2", "stop"]);
    expect(woken[0]!.held).toBeGreaterThanOrEqual(1);
    expect(await here(() => realtimeApi.stopRequested(topic))).toBe("the reader left");
    expect(await here(() => realtimeApi.stopRequested(fresh()))).toBeNull();
    await listener.quit();
  });
});
