import { createServer, type Server } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Redis } from "ioredis";

const counter = await import("../../src/services/security/degradable-counter.js");
const { logger } = await import("../../src/lib/logger.js");

/**
 * The limiter's degraded mode (M47 T47.3c, decision D47.2).
 *
 * ## Why this file exists at all
 *
 * D47.2 makes two obligations explicit, and the second is the reason for the
 * awkward setup below: **the degraded path is tested with the store actually
 * unreachable, not with a mocked error.** A fallback only ever exercised
 * through a mock is a fallback nobody has run — the mock proves the code after
 * the `catch`, and says nothing about whether the real client throws where the
 * code expects, how long it takes, or whether it throws at all.
 *
 * So the "unreachable store" here is a real `ioredis` client pointed at a port
 * that is genuinely closed. It fails the way production fails.
 */

/** A real client pointed at a closed port: unreachable, not mocked. */
function unreachableRedis(port: number): Redis {
  const client = new Redis({
    port,
    host: "127.0.0.1",
    // Fail fast and do not queue: a limiter that waits on a dead store has
    // turned a Redis outage into a latency outage, which is the failure the
    // degraded mode exists to avoid.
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

/** A port nothing is listening on — proved by binding it and letting it go. */
async function closedPort(): Promise<number> {
  const server: Server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

const OPTIONS = {
  limit: 12,
  windowSeconds: 60,
  expectedInstances: 4,
  failClosed: false,
} as const;

describe("the degradable counter (D47.2)", () => {
  let port: number;
  let dead: Redis;

  beforeAll(async () => {
    port = await closedPort();
  });

  beforeEach(() => {
    counter.resetDegradableCountersForTests();
    dead = unreachableRedis(port);
    counter.setCounterClientForTests(dead);
  });

  afterEach(async () => {
    await dead.quit().catch(() => {});
    counter.setCounterClientForTests(null);
  });

  afterAll(() => {
    counter.resetDegradableCountersForTests();
  });

  // ---------------------------------------------------------------------------
  // AC6 — neither open nor closed. Bounded.
  // ---------------------------------------------------------------------------

  it("limits from a bounded local counter when the store is unreachable (AC6)", async () => {
    const key = `test:${Math.random()}`;
    // 12 shared across 4 instances is 3 each. Inaccurate, because instances
    // cannot see each other — and BOUNDED, which is the property that matters.
    const localLimit = OPTIONS.limit / OPTIONS.expectedInstances;

    const verdicts = [];
    for (let i = 0; i < 6; i += 1) verdicts.push(await counter.countAndCheck(key, OPTIONS));

    expect(verdicts.every((v) => v.degraded)).toBe(true);
    const allowed = verdicts.filter((v) => v.allowed).length;
    expect(allowed).toBe(localLimit);
    // NOT fail-open: the flood does not all get through…
    expect(allowed).toBeLessThan(6);
    // …and NOT fail-closed: the first requests were served, so a Redis outage
    // is not an outage.
    expect(allowed).toBeGreaterThan(0);
  });

  it("keeps the full shared limit available to each instance's own window", async () => {
    // Two different keys are two different subjects and do not share a budget.
    const a = `a:${Math.random()}`;
    const b = `b:${Math.random()}`;
    for (let i = 0; i < 3; i += 1) await counter.countAndCheck(a, OPTIONS);
    expect((await counter.countAndCheck(a, OPTIONS)).allowed).toBe(false);
    expect((await counter.countAndCheck(b, OPTIONS)).allowed).toBe(true);
  });

  it("gives a hit back for a failure budget, never below zero, on the local window too", async () => {
    // 12 across 4 instances is 3 here. A try that turned out not to be a
    // failure returns its hit, so the window has room again.
    const key = `refund:${Math.random()}`;
    for (let i = 0; i < 3; i += 1) await counter.countAndCheck(key, OPTIONS);
    await counter.refundCount(key);
    expect((await counter.countAndCheck(key, OPTIONS)).allowed).toBe(true);
    expect((await counter.countAndCheck(key, OPTIONS)).allowed).toBe(false);

    // A refund with nothing counted is not credit for later.
    const fresh = `refund-fresh:${Math.random()}`;
    await counter.refundCount(fresh);
    await counter.refundCount(fresh);
    for (let i = 0; i < 3; i += 1) await counter.countAndCheck(fresh, OPTIONS);
    expect((await counter.countAndCheck(fresh, OPTIONS)).allowed).toBe(false);
  });

  it("never configures a local limit of zero, however many instances are expected", async () => {
    // A deployment that expects more instances than its limit would otherwise
    // divide to nought and refuse everything — fail-closed by arithmetic
    // accident, which is the worst way to arrive at it.
    const verdict = await counter.countAndCheck(`z:${Math.random()}`, {
      ...OPTIONS,
      limit: 2,
      expectedInstances: 50,
    });
    expect(verdict.allowed).toBe(true);
  });

  // ---------------------------------------------------------------------------
  // AC9 — the exception. Authentication-adjacent actions stay fail-CLOSED.
  // ---------------------------------------------------------------------------

  it("refuses outright for an authentication-adjacent action (AC9)", async () => {
    const verdict = await counter.countAndCheck(`auth:${Math.random()}`, {
      ...OPTIONS,
      failClosed: true,
    });
    // A bounded local counter on a credential endpoint is a rate limit an
    // attacker multiplies by the instance count, and that multiplication is
    // the whole attack.
    expect(verdict.allowed).toBe(false);
    expect(verdict.allowed === false && verdict.reason).toBe("store_down");
    expect(verdict.degraded).toBe(true);
  });

  // ---------------------------------------------------------------------------
  // AC7 — observable, ONCE per transition rather than per request.
  // ---------------------------------------------------------------------------

  it("logs entering the degraded mode once, not once per request (AC7)", async () => {
    const errors = vi.spyOn(logger, "error").mockImplementation(() => logger);
    const key = `log:${Math.random()}`;

    for (let i = 0; i < 25; i += 1) await counter.countAndCheck(key, OPTIONS);

    const entries = errors.mock.calls.filter((call) => JSON.stringify(call).includes("DEGRADED"));
    // An outage must produce a signal, not a flood that buries the signal.
    expect(entries).toHaveLength(1);
    expect(counter.countersDegraded()).toBe(true);
    errors.mockRestore();
  });

  it("reports the degraded state so an operator can see it", async () => {
    expect(counter.countersDegraded()).toBe(false);
    await counter.countAndCheck(`state:${Math.random()}`, OPTIONS);
    // Otherwise the one piece of state that changes what every threshold means
    // would be visible only in the logs.
    expect(counter.countersDegraded()).toBe(true);
  });
});

/**
 * Recovery, which needs a store that is actually reachable.
 *
 * Skipped when there is no Redis to talk to, rather than mocked: the whole
 * point of this file is that the store is real.
 */
describe("recovery from the degraded mode (AC10)", () => {
  let live: Redis | null = null;

  beforeAll(async () => {
    const url = process.env.REDIS_URL;
    if (!url) return;
    const client = new Redis(url, {
      connectTimeout: 500,
      maxRetriesPerRequest: 0,
      retryStrategy: () => null,
      lazyConnect: true,
    });
    client.on("error", () => {});
    try {
      await client.connect();
      await client.ping();
      live = client;
    } catch {
      await client.quit().catch(() => {});
    }
  });

  afterAll(async () => {
    await live?.quit().catch(() => {});
    counter.setCounterClientForTests(null);
    counter.resetDegradableCountersForTests();
  });

  it.runIf(process.env.REDIS_URL)(
    "carries what was spent locally into the shared store, so recovery is not a burst",
    async () => {
      if (!live) return;
      counter.resetDegradableCountersForTests();
      const key = `m47:recovery:${Math.random()}`;

      // Spend two locally while the store is unreachable.
      const port = await closedPort();
      const dead = unreachableRedis(port);
      counter.setCounterClientForTests(dead);
      await counter.countAndCheck(key, OPTIONS);
      await counter.countAndCheck(key, OPTIONS);
      await dead.quit().catch(() => {});

      // The store comes back.
      counter.setCounterClientForTests(live);
      const carried = await counter.reconcileAfterRecovery();

      // What an instance already spent still counts against the shared limit.
      // Discarding the local windows would hand every instance a fresh full
      // allowance in the same moment — a thundering herd immediately after an
      // outage, which is when the system is least able to take one.
      expect(carried).toBe(2);
      expect(Number(await live.get(key))).toBe(2);
      await live.del(key);
    },
  );
});
