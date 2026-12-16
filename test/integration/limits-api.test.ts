import { createServer, type Server } from "node:net";
import { Redis } from "ioredis";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  LockBusyError,
  limitsApi,
  tooManyRequests,
} from "../../src/modules/kernel/public/limits.js";
import { counterKey, lockKey } from "../../src/services/limits/keys.js";
import { createLocks, setLockRedisForTests } from "../../src/services/limits/lock.js";
import {
  resetDegradableCountersForTests,
  setCounterClientForTests,
} from "../../src/services/security/degradable-counter.js";

/**
 * A count and a lock a module can call, on a real Redis (M81 T81.18).
 *
 * Every property here is the store's: a SET that only one caller wins, a key
 * that expires, a script that compares before it deletes. So nothing is a
 * double, and the unreachable store is a real client pointed at a closed port.
 *
 * "Another process" is a second connection with its own `createLocks`: what a
 * worker is to the API, as far as the store can tell.
 *
 * The lock's exclusion is one atomic statement, so it is asserted the way the
 * lane contract asks for one ("A raced `app.inject` is not evidence"): the
 * statement is called twice in sequence and the second is refused, and the
 * `withLock` case holds the first caller inside its work while the second
 * arrives. Neither depends on who wins a race.
 */

const live = () => {
  const client = new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: null });
  client.on("error", () => {});
  return client;
};

let run = 0;
/** A name nobody else in this file, or in another worker on this Redis, uses. */
const fresh = (what: string) =>
  `probe_limits:${what}:${process.pid}x${Date.now().toString(36)}x${(run += 1)}`;

const keyOf = (error: unknown) => (error as { messageKey?: string }).messageKey;

/** A promise and the hand that settles it. */
function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}

/** A port nothing listens on, proved by binding it and letting it go. */
async function closedPort(): Promise<number> {
  const server: Server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

function unreachable(port: number): Redis {
  const client = new Redis({
    port,
    host: "127.0.0.1",
    connectTimeout: 150,
    commandTimeout: 150,
    maxRetriesPerRequest: 0,
    retryStrategy: () => null,
    enableOfflineQueue: false,
    lazyConnect: true,
  });
  client.on("error", () => {});
  return client;
}

let store: Redis;
let other: Redis;

beforeAll(async () => {
  store = live();
  other = live();
  await store.ping();
  await other.ping();
});
afterEach(() => {
  setLockRedisForTests(null);
  setCounterClientForTests(store);
  resetDegradableCountersForTests();
});
afterAll(async () => {
  setCounterClientForTests(null);
  await store.quit();
  await other.quit();
});
beforeAll(() => setCounterClientForTests(store));

describe("limitsApi.hit — a count a module keeps", () => {
  const RULE = { limit: 3, windowSeconds: 60 };

  it("AC1 — a rule of 3 in 60 seconds: the fourth hit is refused with a wait of at most 60, and another key is unaffected", async () => {
    const key = fresh("count");
    const first = await limitsApi.hit(key, RULE);
    expect(first).toEqual({ allowed: true, remaining: 2, retryAfterSeconds: 0 });
    expect(await limitsApi.hit(key, RULE)).toMatchObject({ allowed: true, remaining: 1 });
    expect(await limitsApi.hit(key, RULE)).toMatchObject({ allowed: true, remaining: 0 });

    const fourth = await limitsApi.hit(key, RULE);
    expect(fourth.allowed).toBe(false);
    expect(fourth.remaining).toBe(0);
    expect(fourth.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(fourth.retryAfterSeconds).toBeLessThanOrEqual(60);

    // The store holds what was said: four counted, under this layer's prefix,
    // in a window that ends.
    expect(await store.get(counterKey(key))).toBe("4");
    const left = await store.ttl(counterKey(key));
    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThanOrEqual(60);

    expect(await limitsApi.hit(fresh("count"), RULE)).toMatchObject({
      allowed: true,
      remaining: 2,
    });
  });

  it("a window that ended counts from one again", async () => {
    const key = fresh("window");
    const rule = { limit: 1, windowSeconds: 1 };
    expect((await limitsApi.hit(key, rule)).allowed).toBe(true);
    expect((await limitsApi.hit(key, rule)).allowed).toBe(false);
    await expect.poll(() => store.exists(counterKey(key)), { timeout: 3_000 }).toBe(0);
    expect((await limitsApi.hit(key, rule)).allowed).toBe(true);
  });

  it("a counter left without an expiry is given one where it refuses, and not for ever", async () => {
    // What INCR without its EXPIRE leaves behind: a process that died between
    // the two commands.
    const key = fresh("leaked");
    await store.set(counterKey(key), "7");
    expect(await store.ttl(counterKey(key))).toBe(-1);

    const refused = await limitsApi.hit(key, RULE);
    expect(refused).toEqual({ allowed: false, remaining: 0, retryAfterSeconds: 60 });
    const left = await store.ttl(counterKey(key));
    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThanOrEqual(60);
  });

  it("tooManyRequests builds the 429 under the module's key, with the wait it was told", async () => {
    const key = fresh("refusal");
    await limitsApi.hit(key, { limit: 1, windowSeconds: 30 });
    const refused = await limitsApi.hit(key, { limit: 1, windowSeconds: 30 });
    const error = tooManyRequests(refused, "probe_limits.too_many");
    expect(error).toMatchObject({ statusCode: 429, messageKey: "probe_limits.too_many" });
    expect(error.retryAfterSeconds).toBe(refused.retryAfterSeconds);
    expect(error.retryAfterSeconds).toBeLessThanOrEqual(30);
  });

  it("refuses a key that does not begin with a module's id, and a rule that is not a whole number", async () => {
    await expect(limitsApi.hit("no-module-here", RULE)).rejects.toThrow(/<module id>:<what>/);
    await expect(limitsApi.hit("Probe:x", RULE)).rejects.toThrow(/<module id>:<what>/);
    await expect(limitsApi.hit(fresh("rule"), { limit: 0, windowSeconds: 60 })).rejects.toThrow(
      /whole limit/,
    );
    await expect(limitsApi.hit(fresh("rule"), { limit: 3, windowSeconds: 0.5 })).rejects.toThrow(
      /whole limit/,
    );
  });

  describe("with the store unreachable", () => {
    let dead: Redis;
    beforeAll(async () => {
      dead = unreachable(await closedPort());
    });
    afterAll(async () => {
      await dead.quit().catch(() => {});
    });

    it("counts in this process by default, and still refuses past the limit", async () => {
      setCounterClientForTests(dead);
      const key = fresh("degraded");
      for (let i = 0; i < 3; i += 1) expect((await limitsApi.hit(key, RULE)).allowed).toBe(true);
      const fourth = await limitsApi.hit(key, RULE);
      expect(fourth.allowed).toBe(false);
      expect(fourth.retryAfterSeconds).toBeGreaterThanOrEqual(1);
      expect(fourth.retryAfterSeconds).toBeLessThanOrEqual(60);
    });

    it("refuses the first hit where the rule is failClosed", async () => {
      setCounterClientForTests(dead);
      const refused = await limitsApi.hit(fresh("closed"), { ...RULE, failClosed: true });
      expect(refused.allowed).toBe(false);
      expect(refused.remaining).toBe(0);
      expect(refused.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    });
  });
});

describe("limitsApi — a lock a module takes", () => {
  const TTL = { ttlMs: 30_000 };

  it("the statement that takes a lock is refused the second time, from this connection and from another", async () => {
    const key = fresh("statement");
    const elsewhere = createLocks(() => other);
    const first = await limitsApi.acquire(key, TTL);
    expect(first).not.toBeNull();
    expect(await limitsApi.acquire(key, TTL)).toBeNull();
    expect(await elsewhere.acquire(key, TTL)).toBeNull();
    // What is stored is the first holder's token, with a lifetime.
    expect(await store.get(lockKey(key))).toBe(first!.token);
    const left = await store.pttl(lockKey(key));
    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThanOrEqual(30_000);
    await first!.release();
    expect(await store.exists(lockKey(key))).toBe(0);
  });

  it("AC2 — of two concurrent withLock calls for one key one runs and the other gets LockBusyError; after the first ends, a third runs", async () => {
    const key = fresh("with");
    const elsewhere = createLocks(() => other);
    const inside = deferred();
    const letGo = deferred();
    const ran: string[] = [];

    // The first is held inside its work until the second has been answered.
    const first = limitsApi.withLock(key, TTL, async () => {
      ran.push("first");
      inside.resolve();
      await letGo.promise;
      return "first's";
    });
    await inside.promise;

    const second = await elsewhere
      .withLock(key, TTL, () => {
        ran.push("second");
        return Promise.resolve("second's");
      })
      .catch((error: unknown) => error);
    expect(second).toBeInstanceOf(LockBusyError);
    expect(second).toMatchObject({ statusCode: 409, messageKey: "limits.busy", lock: key });
    expect(ran).toEqual(["first"]);

    letGo.resolve();
    expect(await first).toBe("first's");
    expect(await store.exists(lockKey(key))).toBe(0);

    expect(
      await elsewhere.withLock(key, TTL, () => {
        ran.push("third");
        return Promise.resolve("third's");
      }),
    ).toBe("third's");
    expect(ran).toEqual(["first", "third"]);
  });

  it("AC2 — started in the same turn from two connections, exactly one of two withLock calls runs", async () => {
    // The outcome scenario beside the mechanism above: nothing here decides
    // who wins, and whoever does, there is one.
    const elsewhere = createLocks(() => other);
    for (let round = 0; round < 5; round += 1) {
      const key = fresh("pair");
      const meet = deferred();
      let running = 0;
      const work = async () => {
        running += 1;
        await meet.promise;
        return "ran";
      };
      const calls = [
        limitsApi.withLock(key, TTL, work).catch((error: unknown) => error),
        elsewhere.withLock(key, TTL, work).catch((error: unknown) => error),
      ];
      // The refused one settles without the winner's leave; the winner waits.
      // The two answers come back on two connections, so the refusal can be
      // read before the winner's grant is: the winner is waited for, not
      // assumed to have started already.
      const refused = await Promise.race(calls);
      expect(refused, `round ${round}`).toBeInstanceOf(LockBusyError);
      await vi.waitFor(() => expect(running, `round ${round}`).toBe(1));
      meet.resolve();
      const outcomes = await Promise.all(calls);
      expect(outcomes.filter((outcome) => outcome === "ran")).toHaveLength(1);
      expect(running, `round ${round}`).toBe(1);
    }
  });

  it("withLock gives the lock up when its work throws", async () => {
    const key = fresh("throws");
    await expect(
      limitsApi.withLock(key, TTL, () => Promise.reject(new Error("the work failed"))),
    ).rejects.toThrow("the work failed");
    expect(await store.exists(lockKey(key))).toBe(0);
  });

  it("AC3 — a holder that never releases: the key is free after its lifetime", async () => {
    const key = fresh("dies");
    const abandoned = await limitsApi.acquire(key, { ttlMs: 200 });
    expect(abandoned).not.toBeNull();
    expect(await limitsApi.acquire(key, TTL)).toBeNull();
    // Nobody releases. The store ends it.
    await expect.poll(() => store.exists(lockKey(key)), { timeout: 3_000 }).toBe(0);
    const next = await limitsApi.acquire(key, TTL);
    expect(next).not.toBeNull();
    expect(next!.token).not.toBe(abandoned!.token);
    await next!.release();
  });

  it("AC4 — a handle acquired in one process and resumed by its token in another is extended and released there; a wrong token does neither", async () => {
    const key = fresh("handed");
    const worker = createLocks(() => other);
    const taken = await limitsApi.acquire(key, { ttlMs: 2_000 });
    expect(taken).not.toBeNull();

    const wrong = worker.resume(key, "not-the-token");
    expect(await wrong.extend(60_000)).toBe(false);
    expect(await store.pttl(lockKey(key))).toBeLessThanOrEqual(2_000);
    await wrong.release();
    expect(await store.get(lockKey(key))).toBe(taken!.token);

    const resumed = worker.resume(key, taken!.token);
    expect(await resumed.extend(60_000)).toBe(true);
    const left = await store.pttl(lockKey(key));
    expect(left).toBeGreaterThan(2_000);
    expect(left).toBeLessThanOrEqual(60_000);

    await resumed.release();
    expect(await store.exists(lockKey(key))).toBe(0);
    // Given up: the first process's handle extends nothing now.
    expect(await taken!.extend(60_000)).toBe(false);
  });

  it("AC5 — a lock whose lifetime ran out and was taken by somebody else is left in place by the first holder's release", async () => {
    const key = fresh("late");
    const elsewhere = createLocks(() => other);
    const slow = await limitsApi.acquire(key, { ttlMs: 150 });
    expect(slow).not.toBeNull();
    await expect.poll(() => store.exists(lockKey(key)), { timeout: 3_000 }).toBe(0);

    const second = await elsewhere.acquire(key, TTL);
    expect(second).not.toBeNull();

    // The first holder finishes late, and does what it always does at the end.
    await slow!.release();
    expect(await store.get(lockKey(key))).toBe(second!.token);
    expect(await slow!.extend(60_000)).toBe(false);
    expect(await store.pttl(lockKey(key))).toBeLessThanOrEqual(30_000);
    // And nobody else is let in by it.
    expect(await limitsApi.acquire(key, TTL)).toBeNull();
    await second!.release();
  });

  it("refuses a lock without a lifetime, and a name that does not begin with a module's id", async () => {
    await expect(limitsApi.acquire(fresh("ttl"), { ttlMs: 0 })).rejects.toThrow(/lifetime/);
    await expect(
      limitsApi.acquire(fresh("ttl"), { ttlMs: Number.POSITIVE_INFINITY }),
    ).rejects.toThrow(/lifetime/);
    await expect(limitsApi.acquire("nomodule", TTL)).rejects.toThrow(/<module id>:<what>/);
    expect(() => limitsApi.resume(fresh("ttl"), "")).toThrow(/token/);
  });

  describe("with the store unreachable", () => {
    let dead: Redis;
    beforeAll(async () => {
      dead = unreachable(await closedPort());
    });
    afterAll(async () => {
      await dead.quit().catch(() => {});
    });

    it("a lock is refused with limits.unavailable, and the work does not run", async () => {
      setLockRedisForTests(dead);
      let ran = false;
      const refused = await limitsApi
        .withLock(fresh("down"), TTL, () => {
          ran = true;
          return Promise.resolve();
        })
        .catch((error: unknown) => error);
      expect(refused).toMatchObject({ statusCode: 503 });
      expect(keyOf(refused)).toBe("limits.unavailable");
      expect(ran).toBe(false);
      await expect(limitsApi.acquire(fresh("down"), TTL)).rejects.toMatchObject({
        messageKey: "limits.unavailable",
      });
    });

    it("a holder is told it has no lock to extend, and its release does not throw", async () => {
      const key = fresh("lost");
      const held = await limitsApi.acquire(key, TTL);
      setLockRedisForTests(dead);
      const blind = limitsApi.resume(key, held!.token);
      expect(await blind.extend(60_000)).toBe(false);
      await expect(blind.release()).resolves.toBeUndefined();
      // The store never heard: the lock is as it was, and ends by its lifetime.
      expect(await store.get(lockKey(key))).toBe(held!.token);
      setLockRedisForTests(null);
      await held!.release();
    });
  });
});
