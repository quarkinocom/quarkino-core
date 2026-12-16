import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { Redis } from "ioredis";
import { PROBE_TIMEOUT_MS } from "../../../src/services/health/readiness.js";
import { withoutComments as stripComments } from "../../endpoint/_meta/org-scope-predicates.js";

/**
 * Endpoint QA — GET /health/ready, the half a mock cannot reach (M30 T30.8 AC 2, #760).
 * Scenarios: docs/endpoints/scenarios/health/GET_health_ready.md
 *
 * 🔴 AC 2 asks for the 503 to be proved "by pointing the probe at a closed port
 * rather than by mocking the probe itself", and the distinction is the entire
 * finding. `test/integration/health-ready.test.ts` mocks `createRedisConnection`
 * and makes `ping` REJECT, which proves the catch block maps a rejection to 503.
 * It cannot prove that a real dead Redis produces a rejection — and it does not:
 * `maxRetriesPerRequest: null` makes ioredis retry a queued command forever, so
 * the ping is queued and the catch never runs.
 *
 * The two tests below are the two halves of that claim, and the first is the one
 * that would have been written as a mock and proved nothing.
 */

/**
 * A port with nothing on it.
 *
 * High, fixed, and outside every range this repo binds (Postgres 5435, Redis
 * 6385, the app's own). It must be genuinely CLOSED rather than merely wrong:
 * against a port where something answers, the same ping rejects in ~20 ms and
 * the hang never appears — which is exactly why this went unnoticed.
 */
const CLOSED_PORT = 45871;

describe("GET /health/ready — the Redis probe against a genuinely closed port (#760)", () => {
  it("🔴 hangs forever unbounded — the behaviour the mocked test asserted away", async () => {
    // This is not a test of our code. It is the evidence for why our code needs
    // the bound: the exact connection `createRedisConnection()` builds, pointed
    // at nothing, never rejects. If ioredis ever changes this, this test fails
    // and the bound below can be reconsidered rather than cargo-culted.
    const dead = new Redis(`redis://127.0.0.1:${CLOSED_PORT}`, { maxRetriesPerRequest: null });
    dead.on("error", () => {});
    try {
      const outcome = await Promise.race([
        dead
          .ping()
          .then(() => "answered")
          .catch(() => "rejected"),
        new Promise<string>((r) => setTimeout(() => r("still pending"), 1_500)),
      ]);
      expect(outcome).toBe("still pending");
    } finally {
      dead.disconnect();
    }
  });

  it("getReadiness() itself answers NOT-ready within the bound — the real code, the real socket", async () => {
    // The honest version of AC 2: no mock anywhere. `REDIS_URL` is repointed at
    // the closed port and the module is imported FRESH, so the connection the
    // real `checkRedis` closes over is built against nothing — the same object,
    // the same options, the same ping. Before #760 this call never returned.
    const original = process.env.REDIS_URL;
    process.env.REDIS_URL = `redis://127.0.0.1:${CLOSED_PORT}`;
    vi.resetModules();
    try {
      const fresh = await import("../../../src/services/health/readiness.js");
      const started = Date.now();
      const readiness = await Promise.race([
        fresh.getReadiness(),
        new Promise<"NEVER ANSWERED">((r) =>
          setTimeout(() => r("NEVER ANSWERED"), fresh.PROBE_TIMEOUT_MS * 5),
        ),
      ]);
      const elapsed = Date.now() - started;

      expect(readiness, "the probe hung — #760 has regressed").not.toBe("NEVER ANSWERED");
      expect(readiness).toMatchObject({ redis: false, ok: false });
      // Bounded, not merely eventual. The two probes race concurrently, so the
      // worst case is one bound and not two.
      expect(elapsed).toBeLessThan(fresh.PROBE_TIMEOUT_MS * 2);
    } finally {
      if (original === undefined) delete process.env.REDIS_URL;
      else process.env.REDIS_URL = original;
      vi.resetModules();
    }
  });

  it("the DATABASE half too — db:false, bounded, and no mock of checkDatabase (#760 AC 2)", async () => {
    // The same shape as the Redis case and for the same reason: the probe's own
    // code runs untouched against a socket that is really not there. Prisma
    // reads DATABASE_URL when the client is constructed, so repointing it and
    // re-importing is enough — but `globalThis.__prisma` is a singleton the test
    // setup may already have filled, and a cached client would quietly connect
    // to the REAL database and make this pass while testing nothing.
    const originalUrl = process.env.DATABASE_URL;
    const originalClient = globalThis.__prisma;
    process.env.DATABASE_URL = `postgresql://nobody:nobody@127.0.0.1:${CLOSED_PORT}/nothing`;
    delete globalThis.__prisma;
    vi.resetModules();
    try {
      const fresh = await import("../../../src/services/health/readiness.js");
      const started = Date.now();
      const readiness = await Promise.race([
        fresh.getReadiness(),
        new Promise<"NEVER ANSWERED">((r) =>
          setTimeout(() => r("NEVER ANSWERED"), fresh.PROBE_TIMEOUT_MS * 5),
        ),
      ]);

      expect(readiness, "the database probe hung").not.toBe("NEVER ANSWERED");
      expect(readiness).toMatchObject({ db: false, ok: false });
      expect(Date.now() - started).toBeLessThan(fresh.PROBE_TIMEOUT_MS * 2);
    } finally {
      if (originalUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = originalUrl;
      globalThis.__prisma = originalClient;
      vi.resetModules();
    }
  });

  it("🔒 the fix did NOT come from weakening the queue connection (#760 AC 3)", async () => {
    // The cheap way to make the probe reject is to drop maxRetriesPerRequest
    // from createRedisConnection — which would fix readiness by breaking every
    // BullMQ worker's blocking read, silently, somewhere else entirely. The
    // connection factory's own comment says why it must stay; this asserts it.
    //
    // 🔴 Comments are stripped FIRST. The factory's own JSDoc names
    // `maxRetriesPerRequest: null` in prose — correctly, and it should keep
    // doing so — and a guard that matched that would be satisfied by the
    // comment while the option was gone from the code. It was: deleting the
    // option left this test green until the strip was added. The same shape as
    // `spend-basis.test.ts`'s CALLS regex, and for the same reason.
    const source = readFileSync(
      new URL("../../../src/lib/queue/connection.ts", import.meta.url),
      "utf8",
    );
    const code = stripComments(source);
    expect(code).toMatch(/maxRetriesPerRequest:\s*null/);
  });

  it("the bound is inside any sane orchestrator timeout, and above a real round trip", () => {
    // A number in a constant is not a decision until something checks its range.
    // Too low and a loaded box reports a healthy dependency as down; too high and
    // the probe outlives the orchestrator's own patience, which is the hang again
    // wearing a different hat.
    expect(PROBE_TIMEOUT_MS).toBeGreaterThanOrEqual(250);
    expect(PROBE_TIMEOUT_MS).toBeLessThanOrEqual(2_000);
  });
});
