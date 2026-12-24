import type { Redis } from "ioredis";
import { createBoundedRedisConnection } from "../queue/connection.js";

/**
 * The version stamp of the instance's message overrides (#20 D14, ADR D-012 E).
 *
 * Every override write commits, then increments this key. Each process reads
 * it on a timer, off the request path, and reloads its snapshot when the value
 * moved. The stamp is the truth and the timer reads it: a process that was
 * reconnecting when a write happened still sees the new value on its next
 * read, which a published message would not have given it.
 *
 * Like the other caches here it degrades: a failed read answers null and a
 * failed increment is swallowed. The runtime also compares the rows
 * themselves every 30 s, so neither failure leaves a process stale for longer
 * than that.
 */

export const MESSAGE_OVERRIDE_STAMP_KEY = "i18n:v1:overrides:version";

let client: Redis | null | undefined;

function getClient(): Redis | null {
  if (client === undefined) {
    try {
      client = createBoundedRedisConnection();
      client.on("error", () => {});
    } catch {
      client = null;
    }
  }
  return client;
}

/** The stamp as stored, `"0"` before the first write, or null when Redis did not answer. */
export async function readMessageOverrideStamp(): Promise<string | null> {
  const redis = getClient();
  if (!redis) return null;
  try {
    return (await redis.get(MESSAGE_OVERRIDE_STAMP_KEY)) ?? "0";
  } catch {
    return null;
  }
}

/** Move the stamp after a committed write. Best effort: the 30 s row comparison heals a miss. */
export async function bumpMessageOverrideStamp(): Promise<void> {
  const redis = getClient();
  if (!redis) return;
  try {
    await redis.incr(MESSAGE_OVERRIDE_STAMP_KEY);
  } catch {
    // best-effort
  }
}
