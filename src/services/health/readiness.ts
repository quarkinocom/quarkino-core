import { prisma } from "../../database/prisma.js";
import { createRedisConnection } from "../../lib/queue/connection.js";
import { checkStorage } from "./storage-probe.js";

/**
 * Readiness (as opposed to liveness): can the API actually serve requests? It
 * checks the two hard dependencies — Postgres and Redis — with the cheapest
 * possible probe each. Every check swallows its error and returns a boolean so
 * the endpoint reports status instead of throwing (and never leaks connection
 * detail).
 *
 * ## 🔴 Every probe is bounded, and that is the whole of #760
 *
 * Swallowing the error is not enough, because against a dependency that is
 * genuinely down the call may never produce one. `createRedisConnection()` sets
 * `maxRetriesPerRequest: null` — required, and load-bearing for BullMQ's
 * blocking reads — which makes ioredis retry a queued command **forever**. A
 * `ping()` issued while the socket is down is queued, never rejected, and the
 * `catch` below never runs. Measured against a closed port: still pending after
 * five seconds. Against a port where something answers: rejected in 20 ms. So
 * the failure needed a genuinely closed port to appear, and the test that
 * covered this mocked the rejection instead — green for the wrong reason.
 *
 * A readiness probe is polled every few seconds by the orchestrator. A probe
 * that hangs therefore **accumulates open requests at the polling rate**, for
 * as long as the outage lasts, during precisely the incident it exists to
 * report. The endpoint that announces the failure becomes a second failure.
 *
 * So the rule here is not "handle the error" but **answer within the bound**: a
 * dependency that cannot say it is healthy in {@link PROBE_TIMEOUT_MS} is not
 * healthy, whether it said so or said nothing. The bound is deliberately far
 * above any real round trip on a loaded box and far below any orchestrator's
 * probe timeout, so a slow-but-alive dependency still reads as up.
 */

/**
 * How long a single dependency probe may take before it counts as failed.
 *
 * One second: two orders of magnitude above a healthy local `SELECT 1` or
 * `PING`, and well inside the shortest readiness timeout anything sane
 * configures (Kubernetes defaults to one second and most operators raise it).
 */
export const PROBE_TIMEOUT_MS = 1_000;

/**
 * Resolve to `false` if `probe` has not answered within the bound.
 *
 * The timer is always cleared, including on the timeout path — an uncleared
 * timer would keep the event loop alive and turn a readiness call into a reason
 * the process cannot exit.
 */
async function withinBound(probe: () => Promise<boolean>): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      probe().catch(() => false),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), PROBE_TIMEOUT_MS);
        // The probe losing the race must not hold the process open either.
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** A probe with how long it took; one that never answers took the bound. */
async function timed(probe: () => Promise<boolean>): Promise<{ ok: boolean; ms: number }> {
  const start = performance.now();
  const ok = await withinBound(probe);
  return { ok, ms: Math.round(performance.now() - start) };
}

// A single long-lived connection for the probe, created lazily so importing
// this module never opens a socket (keeps tests + the liveness path cheap).
let redis: ReturnType<typeof createRedisConnection> | null = null;
function redisClient() {
  return (redis ??= createRedisConnection());
}

export async function checkDatabase(): Promise<boolean> {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}

export async function checkRedis(): Promise<boolean> {
  try {
    return (await redisClient().ping()) === "PONG";
  } catch {
    return false;
  }
}

export interface Readiness {
  db: boolean;
  redis: boolean;
  /**
   * Whether object storage answered its last (cached) probe (#158). Reported,
   * not required: see `storage-probe.ts` for why it does not decide `ok`.
   */
  storage: boolean;
  ok: boolean;
}

/**
 * The same probes with how long the two hard dependencies took (#222), for the
 * panel's own tile. Not part of `getReadiness`, whose answer is public: a timing
 * there would tell anybody when the database is under strain.
 */
export async function measureReadiness(): Promise<
  Readiness & { latencyMs: { db: number; redis: number } }
> {
  // Bounded here rather than inside each check, so the two probes keep their
  // own meaning ("can I talk to this?") and the deadline stays one decision in
  // one place. Both still run concurrently, so the worst case is the bound, not
  // twice it.
  const [db, redisOk, storage] = await Promise.all([
    timed(checkDatabase),
    timed(checkRedis),
    withinBound(() => checkStorage()),
  ]);
  return {
    db: db.ok,
    redis: redisOk.ok,
    storage,
    ok: db.ok && redisOk.ok,
    latencyMs: { db: db.ms, redis: redisOk.ms },
  };
}

export async function getReadiness(): Promise<Readiness> {
  const { db, redis: redisOk, storage, ok } = await measureReadiness();
  return { db, redis: redisOk, storage, ok };
}
