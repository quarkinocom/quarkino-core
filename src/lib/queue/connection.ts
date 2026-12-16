import { Redis } from "ioredis";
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
export function createRedisConnection() {
  const redis = new Redis(requireEnv("REDIS_URL"), {
    maxRetriesPerRequest: null,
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
