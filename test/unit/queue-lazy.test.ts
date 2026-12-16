import { describe, expect, it, vi } from "vitest";
import { isRedisInstance } from "bullmq";

/**
 * BUG-TESTING-01 — `src/lib/queue/queues.ts` used to construct eight BullMQ
 * queues at import time, and BullMQ takes anything that is not a Redis client
 * for connection *options*, merging it over its own hardcoded
 * `{ host: "127.0.0.1", port: 6379 }`. Three suites that stood in for the Redis
 * client with a cache-shaped object therefore opened eight connections each to
 * whatever answered on 6379 — never reading `REDIS_URL`, and never failing,
 * because a refused connection is only retried.
 *
 * Both halves of the fix are asserted here: nothing is built at import, and a
 * stand-in that BullMQ would not recognise is refused by name instead of
 * quietly dialling out.
 */

/** Exactly the stand-in the three affected suites used. */
const stub = vi.hoisted(() => ({
  connections: 0,
  client: {
    get: () => Promise.resolve(null),
    set: () => Promise.resolve("OK"),
    del: () => Promise.resolve(0),
    scan: () => Promise.resolve(["0", []]),
    on: () => {},
  },
}));

vi.mock("../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => {
    stub.connections += 1;
    return stub.client;
  },
}));

const queues = await import("../../src/lib/queue/queues.js");

describe("queue construction (BUG-TESTING-01)", () => {
  it("opens no connection merely by importing the module", () => {
    expect(stub.connections).toBe(0);
  });

  it("refuses a stand-in BullMQ would silently treat as connection options", () => {
    // The premise of the whole guard: this object is not a client to BullMQ.
    expect(isRedisInstance(stub.client)).toBe(false);

    expect(() => queues.notificationDeliveryQueue.add("deliver", {})).toThrow(
      /src\/lib\/queue\/queues\.js/,
    );
  });

  it("refuses it on the scheduler path too", async () => {
    await expect(queues.scheduleContentSweep(60_000)).rejects.toThrow(/127\.0\.0\.1:6379/);
  });

  it("names the missing method, so the fix is obvious from the message", () => {
    expect(() => queues.revalidationQueue.add("revalidate", {})).toThrow(/connect\(\)/);
  });
});
