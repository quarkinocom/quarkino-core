import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runInComposition, type Composition } from "../../src/modules/composed.js";
import { composeUnits } from "../../src/modules/composition.js";
import { defineModule } from "../../src/modules/define.js";
import { selectModules } from "../../src/modules/selection.js";
import { realtimeApi, resetRealtimeLossesForTests } from "../../src/services/realtime/api.js";
import { defineStreamKind } from "../../src/services/realtime/define.js";
import { setRealtimeRedisForTests } from "../../src/services/realtime/log.js";
import { resetDatabase } from "../helpers/db.js";
import { setFeature } from "../helpers/features.js";

/**
 * A producer's writer, on a real Redis (M81 T81.6).
 *
 * What it promises is about time and order: pieces written close together
 * become one event, a write is in the log when it resolves, and nothing is
 * reordered by the joining. None of that is visible to a double.
 */

const DATA = (properties: Record<string, unknown> = {}) => ({
  type: "object",
  additionalProperties: false,
  properties,
});
const TEXT = DATA({ text: { type: "string", maxLength: 20_000 } });

const answer = defineStreamKind({
  key: "probe_writer.answer",
  since: "1.2.0",
  description: "An answer, in pieces.",
  audience: { type: "owner" },
  events: { delta: TEXT, note: TEXT, done: DATA() },
  terminal: ["done"],
  retention: { maxEvents: 1000, ttlSeconds: 60 },
  slowConsumer: "disconnect",
  coalesce: {
    event: "delta",
    merge: (earlier, later) => ({
      text: (earlier as { text: string }).text + (later as { text: string }).text,
    }),
  },
});
const plain = defineStreamKind({ ...answer, key: "probe_writer.plain", coalesce: undefined });

const probe = defineModule({
  id: "probe_writer",
  label: "Probe writer",
  description: "Declares stream kinds for the writer's tests.",
  dependsOn: [],
  contributes: { streamKinds: [answer, plain] },
});
const COMPOSITION: Composition = composeUnits(selectModules([probe]).units);
const here = <T>(fn: () => T): T => runInComposition(COMPOSITION, fn);

let run = 0;
const fresh = (kind = answer) =>
  realtimeApi.topic(kind, `w${process.pid}x${Date.now().toString(36)}x${(run += 1)}`);
const read = (topic: string) => here(() => realtimeApi.read(topic));
const texts = async (topic: string) =>
  (await read(topic)).events.map((event) => [event.name, (event.data as { text?: string }).text]);

describe("realtimeApi.writer (T81.6)", () => {
  let redis: Redis;

  beforeAll(async () => {
    redis = new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: null });
    await resetDatabase();
    await setFeature("realtime", true);
  });
  afterAll(async () => {
    setRealtimeRedisForTests(null);
    await redis.quit();
  });
  beforeEach(() => {
    setRealtimeRedisForTests(redis);
    resetRealtimeLossesForTests();
  });

  it("joins the pieces written within flushMs into one event, and each write resolves when it is in the log", () =>
    here(async () => {
      const topic = fresh();
      const writer = here(() => realtimeApi.writer(topic, { flushMs: 30 }));
      const writes = ["Hel", "lo ", "the", "re"].map((text) => writer.write("delta", { text }));
      // Nothing is in the log until the window closes, and no write has resolved.
      expect((await read(topic)).events).toEqual([]);
      await Promise.all(writes);
      expect(await texts(topic)).toEqual([["delta", "Hello there"]]);

      // A piece written after the window is the next event.
      await writer.write("delta", { text: "!" });
      expect(await texts(topic)).toEqual([
        ["delta", "Hello there"],
        ["delta", "!"],
      ]);
      await writer.end("done", {});
      expect(await read(topic)).toMatchObject({ closed: true });
    }));

  it("keeps the order: an event of another name flushes what was waiting, and is not joined", () =>
    here(async () => {
      const topic = fresh();
      const writer = here(() => realtimeApi.writer(topic, { flushMs: 5_000 }));
      const all = [
        writer.write("delta", { text: "a" }),
        writer.write("delta", { text: "b" }),
        writer.write("note", { text: "between" }),
        writer.write("delta", { text: "c" }),
      ];
      // `end` flushes whatever the window still holds, then closes.
      await writer.end("done", {});
      await Promise.all(all);
      expect(await texts(topic)).toEqual([
        ["delta", "ab"],
        ["note", "between"],
        ["delta", "c"],
        ["done", undefined],
      ]);
    }));

  it("publishes a joined piece at once when it reaches maxBytes, and joins nothing for a kind that does not coalesce", () =>
    here(async () => {
      const topic = fresh();
      const writer = here(() => realtimeApi.writer(topic, { flushMs: 5_000, maxBytes: 100 }));
      await writer.write("delta", { text: "x".repeat(200) });
      expect((await read(topic)).events).toHaveLength(1);
      writer.dispose();

      const other = fresh(plain);
      const unjoined = here(() => realtimeApi.writer(other, { flushMs: 5_000 }));
      await Promise.all([
        unjoined.write("delta", { text: "a" }),
        unjoined.write("delta", { text: "b" }),
      ]);
      expect(await texts(other)).toEqual([
        ["delta", "a"],
        ["delta", "b"],
      ]);
      unjoined.dispose();
    }));

  it("rejects a write after end, and a write of data its kind does not describe", () =>
    here(async () => {
      const topic = fresh();
      const writer = here(() => realtimeApi.writer(topic));
      await expect(writer.write("delta", { text: 7 })).rejects.toMatchObject({
        messageKey: "realtime.invalid_event",
      });
      await writer.end("done", {});
      await expect(writer.write("delta", { text: "late" })).rejects.toMatchObject({
        messageKey: "realtime.topic_closed",
      });
      await expect(writer.end("done", {})).rejects.toMatchObject({
        messageKey: "realtime.topic_closed",
      });
      expect((await read(topic)).events.map((event) => event.name)).toEqual(["done"]);
    }));

  it("aborts stopRequested once a stop was asked for: seen after the next write, and without one", () =>
    here(async () => {
      const topic = fresh();
      const writer = here(() => realtimeApi.writer(topic, { flushMs: 0 }));
      await writer.write("delta", { text: "a" });
      expect(writer.stopRequested.aborted).toBe(false);
      await here(() => realtimeApi.requestStop(topic, "enough"));
      await writer.write("delta", { text: "b" });
      await expect.poll(() => writer.stopRequested.aborted).toBe(true);
      expect(writer.stopRequested.reason).toBe("enough");
      writer.dispose();

      // A producer that is waiting on its provider writes nothing, and still learns of it.
      const quiet = fresh();
      const waiting = here(() => realtimeApi.writer(quiet));
      await here(() => realtimeApi.requestStop(quiet));
      await expect.poll(() => waiting.stopRequested.aborted, { timeout: 2_000 }).toBe(true);
      waiting.dispose();
    }));
});
