import { Redis, type RedisOptions } from "ioredis";
import { requireEnv } from "../../config/load-env.js";
import { trackConnection } from "../open-connections.js";

/**
 * BullMQ requires `maxRetriesPerRequest: null` on any connection used for
 * blocking commands (workers use blocking reads internally) — without it,
 * ioredis gives up retrying after its own default limit and BullMQ throws.
 * Every Queue/Worker in this project should create its connection through
 * this factory instead of `new Redis()` directly, so that requirement
 * never gets forgotten in a new file.
 */
export function createRedisConnection(extra: RedisOptions = {}) {
  const redis = new Redis(requireEnv("REDIS_URL"), {
    maxRetriesPerRequest: null,
    ...extra,
  });
  // A command closes what it opened (`src/lib/open-connections.ts`). One this
  // process closed itself (a subscriber, per socket) is forgotten when it ends.
  const forget = trackConnection(async () => {
    if (redis.status === "ready") await redis.quit();
    else redis.disconnect();
  });
  redis.once("end", forget);
  return redis;
}

/**
 * How long a command of a request path waits for Redis before it is given up.
 * Two orders of magnitude above a healthy round trip, and inside the one second
 * a readiness probe is allowed (`PROBE_TIMEOUT_MS`).
 */
export const REQUEST_PATH_COMMAND_TIMEOUT_MS = 1_000;

/**
 * A connection for something a request waits on: the rate limiter, a cache read
 * on the way to every answer (F-326).
 *
 * `createRedisConnection` retries a queued command for ever, which BullMQ needs
 * and a request must not: against a Redis that is away, or that accepts the
 * socket and never answers, every request that touches it would hang for as long
 * as the outage lasts, the readiness probe that reports the outage among them.
 * `commandTimeout` rejects the command after the bound, whether it was sent or
 * is still in the offline queue; the callers already treat a rejection as "no
 * answer from the cache" (and the limiter as "do not limit").
 */
export function createBoundedRedisConnection() {
  return createRedisConnection({ commandTimeout: REQUEST_PATH_COMMAND_TIMEOUT_MS });
}
