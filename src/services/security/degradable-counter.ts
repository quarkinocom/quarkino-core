import type { Redis } from "ioredis";
import { logger } from "../../lib/logger.js";
import { createRedisConnection } from "../../lib/queue/connection.js";

/**
 * A counter that keeps working, imprecisely, when the shared store is gone
 * (M47 T47.3c, decision D47.2).
 *
 * ## The trade, and why the binary framing is what made it look unanswerable
 *
 * "Fail open or fail closed" has two answers and both are bad in the same
 * specific way. Fail-closed turns a Redis outage into a total outage and makes
 * the gate a single point of failure for the whole building. Fail-open sends
 * the entire flood downstream at exactly the moment Redis fell over — which is
 * plausibly *because* of that flood.
 *
 * The production answer, and the one this takes: when the shared store is
 * unreachable, **each instance falls back to its own in-memory counter at
 * `limit / expectedInstances`**. Inaccurate, because instances cannot see each
 * other — and BOUNDED, which is the property that matters. A Redis failure then
 * costs precision, not availability and not protection.
 *
 * Two obligations come with that, and both are acceptance criteria rather than
 * intentions:
 *
 *   · it is **observable** — entering and leaving the degraded mode logs ONCE
 *     per transition, never per request, so an outage produces a signal rather
 *     than a flood that buries it;
 *   · the degraded path is **tested with the store actually unreachable**, not
 *     with a mocked error. A fallback only ever exercised through a mock is a
 *     fallback nobody has run.
 *
 * ## The one exception
 *
 * Authentication-adjacent actions stay fail-CLOSED. A bounded local counter on
 * a credential-stuffing endpoint is a rate limit an attacker multiplies by the
 * number of instances, and that multiplication is the whole attack.
 */

export type CounterVerdict =
  | { readonly allowed: true; readonly degraded: boolean; readonly count: number }
  /** Refused. `reason` distinguishes "over the limit" from "we cannot tell". */
  | {
      readonly allowed: false;
      readonly degraded: boolean;
      readonly reason: "limit" | "store_down";
    };

export interface CounterOptions {
  /** The shared limit across the whole deployment. */
  readonly limit: number;
  /** Seconds the window lasts. */
  readonly windowSeconds: number;
  /** How many API instances are expected to be running. */
  readonly expectedInstances: number;
  /**
   * Whether this action refuses outright when the store is unreachable, rather
   * than falling back to a local counter.
   */
  readonly failClosed: boolean;
}

/** One local window: a count and when it resets. */
interface LocalWindow {
  count: number;
  resetAt: number;
}

const local = new Map<string, LocalWindow>();

/** Whether we are currently in the degraded mode, for one-shot logging. */
let degraded = false;

/**
 * When the shared store was last seen working.
 *
 * Used by the recovery rule below — leaving the degraded mode must not hand
 * every instance a fresh full allowance at once (AC10).
 */
let lastHealthyAt = Date.now();

let client: Redis | null | undefined;

function getClient(): Redis | null {
  if (client === undefined) {
    try {
      client = createRedisConnection();
      client.on("error", () => {});
    } catch {
      client = null;
    }
  }
  return client;
}

/** Log the transition ONCE, never per request (AC7). */
function setDegraded(next: boolean, key: string): void {
  if (next === degraded) return;
  degraded = next;
  if (next) {
    logger.error(
      { key },
      "abuse-control counters entered DEGRADED mode: the shared store is unreachable, so each " +
        "instance is now limiting from its own bounded in-memory counter",
    );
  } else {
    logger.warn(
      { key, degradedForMs: Date.now() - lastHealthyAt },
      "abuse-control counters left degraded mode: the shared store is reachable again",
    );
    lastHealthyAt = Date.now();
  }
}

/**
 * A verdict, with what a caller needs to tell somebody how long to wait (M81
 * T81.18): how many are left in the window, and when the window ends.
 */
export interface CounterReading {
  readonly verdict: CounterVerdict;
  /** How many more this window allows. 0 where it was refused. */
  readonly remaining: number;
  /** Seconds until the window ends, where it was refused for the limit; else 0. */
  readonly retryAfterSeconds: number;
}

/**
 * Count one hit against `key` and say whether it is allowed.
 *
 * The shared path is a plain INCR with an expiry. The local path is the same
 * arithmetic against a smaller limit.
 */
export async function countAndCheck(key: string, options: CounterOptions): Promise<CounterVerdict> {
  return (await countAndRead(key, options)).verdict;
}

/** `countAndCheck`, with the reading beside the verdict. One count, two shapes. */
export async function countAndRead(key: string, options: CounterOptions): Promise<CounterReading> {
  const redis = getClient();
  if (redis) {
    try {
      const count = await redis.incr(key);
      // Only set the expiry on the first hit of a window; re-setting it on
      // every hit would slide the window forward forever and mean it never
      // resets under sustained traffic.
      if (count === 1) await redis.expire(key, options.windowSeconds);
      setDegraded(false, key);
      if (count <= options.limit) {
        return {
          verdict: { allowed: true, degraded: false, count },
          remaining: options.limit - count,
          retryAfterSeconds: 0,
        };
      }
      return {
        verdict: { allowed: false, degraded: false, reason: "limit" },
        remaining: 0,
        retryAfterSeconds: await windowLeft(redis, key, options.windowSeconds),
      };
    } catch {
      // Fall through to the degraded path. Deliberately not logged here — the
      // transition is logged once by `setDegraded`, and logging per failed
      // command is the flood this exists to avoid.
    }
  }

  setDegraded(true, key);

  // 🔒 The exception. A bounded local counter on a credential endpoint is a
  // limit an attacker multiplies by the instance count, so these refuse
  // outright instead.
  if (options.failClosed) {
    return {
      verdict: { allowed: false, degraded: true, reason: "store_down" },
      remaining: 0,
      // Nobody knows when the store is back; the window is not what is waited for.
      retryAfterSeconds: Math.min(options.windowSeconds, STORE_DOWN_RETRY_SECONDS),
    };
  }

  return countLocally(key, options);
}

/**
 * Give back one hit `countAndCheck` took, for a budget of FAILURES.
 *
 * A failure budget cannot be checked first and counted after: two tries that
 * arrive together both read "one left" and both go through, so the bound is
 * whatever the attacker's concurrency is. So every try takes a hit up front,
 * which is atomic, and a try that turned out not to be a failure gives it back.
 * The count can then never pass the limit by more than the tries in flight,
 * and a try that succeeded has cost nothing once it returns.
 *
 * Never below zero, and never an error: the try already has its answer, and a
 * store that went away in between leaves at most one hit too many in a window
 * that ends anyway.
 */
export async function refundCount(key: string): Promise<void> {
  const redis = getClient();
  if (redis && !degraded) {
    try {
      const left = await redis.decr(key);
      if (left < 0) await redis.del(key);
      return;
    } catch {
      // Gone between the hit and the refund; the local window, if any, is next.
    }
  }
  const window = local.get(key);
  if (window && window.count > 0) window.count -= 1;
}

/** What a caller refused because the store is down is told to wait: short, and a guess. */
const STORE_DOWN_RETRY_SECONDS = 10;

/**
 * How long a refused key's window still lasts, and the repair of a window that
 * would never end (M81 T81.18).
 *
 * INCR and EXPIRE above are two commands. A process that died between them, or
 * a store that answered the first and not the second, leaves a counter with no
 * expiry: the race the Redis documentation names for this pattern
 * (https://redis.io/docs/latest/commands/incr/, "rate limiter 2"). Such a key
 * counts for ever and, once past its limit, refuses for ever. A refusal is
 * where that would be felt, so a refusal is where it is looked for: a key
 * found without an expiry is given one.
 */
async function windowLeft(redis: Redis, key: string, windowSeconds: number): Promise<number> {
  try {
    const left = await redis.ttl(key);
    if (left > 0) return Math.min(left, windowSeconds);
    // -1: the key has no expiry. -2 (or 0): it ended between the two commands.
    if (left === -1) await redis.expire(key, windowSeconds);
    return left === -1 ? windowSeconds : 1;
  } catch {
    // The count was taken and the verdict stands; only the wait is a guess.
    return windowSeconds;
  }
}

/** The degraded arithmetic: the shared limit divided across the instances. */
function countLocally(key: string, options: CounterOptions): CounterReading {
  // At least 1, so a deployment that expects more instances than its limit does
  // not accidentally configure a limit of zero and refuse everything.
  const localLimit = Math.max(
    1,
    Math.floor(options.limit / Math.max(1, options.expectedInstances)),
  );
  const now = Date.now();
  const window = local.get(key);

  if (!window || window.resetAt <= now) {
    local.set(key, { count: 1, resetAt: now + options.windowSeconds * 1_000 });
    return {
      verdict: { allowed: true, degraded: true, count: 1 },
      remaining: localLimit - 1,
      retryAfterSeconds: 0,
    };
  }

  window.count += 1;
  return window.count > localLimit
    ? {
        verdict: { allowed: false, degraded: true, reason: "limit" },
        remaining: 0,
        retryAfterSeconds: Math.max(1, Math.ceil((window.resetAt - now) / 1_000)),
      }
    : {
        verdict: { allowed: true, degraded: true, count: window.count },
        remaining: localLimit - window.count,
        retryAfterSeconds: 0,
      };
}

/**
 * Whether the counters are degraded right now. For the ops view, and for the
 * test that asserts the transition is logged once rather than per request.
 */
export function countersDegraded(): boolean {
  return degraded;
}

/**
 * Recovery without a burst (AC10).
 *
 * When the shared store comes back, the local windows are NOT simply
 * discarded — dropping them would hand every instance a fresh full allowance
 * in the same moment, which is a thundering herd immediately after an outage,
 * i.e. exactly when the system is least able to take one. Instead each local
 * window is carried into the shared store, so what an instance has already
 * spent still counts against the shared limit for the remainder of its window.
 */
export async function reconcileAfterRecovery(): Promise<number> {
  const redis = getClient();
  if (!redis || local.size === 0) return 0;

  let carried = 0;
  const now = Date.now();
  for (const [key, window] of local) {
    if (window.resetAt <= now) {
      local.delete(key);
      continue;
    }
    try {
      await redis.incrby(key, window.count);
      const remaining = Math.max(1, Math.ceil((window.resetAt - now) / 1_000));
      await redis.expire(key, remaining);
      local.delete(key);
      carried += window.count;
    } catch {
      // Still down. The local window stays and is carried next time.
      return carried;
    }
  }
  return carried;
}

/** Test seam: forget every local window and the degraded flag. */
export function resetDegradableCountersForTests(): void {
  local.clear();
  degraded = false;
  lastHealthyAt = Date.now();
}

/** Test seam: point the counter at a specific client, or at none. */
export function setCounterClientForTests(next: Redis | null): void {
  client = next;
}
