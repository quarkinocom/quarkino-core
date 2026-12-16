import type { Redis } from "ioredis";
import { createRedisConnection } from "../queue/connection.js";

/**
 * Per-widget server-side cache for the admin dashboard (M19). Each resolved
 * widget's typed data is cached under a key built from its widgetKey + config +
 * range (+ the admin id for self-scoped widgets), with **the widget's own TTL**.
 * A soft refresh serves a fresh hit; a hard refresh bypasses and repopulates.
 *
 * Like the other caches here it is a pure optimization — every op degrades to a
 * no-op if Redis is down (tests run with no Redis), so a resolver simply runs
 * every time instead of crashing.
 */

const KEY_PREFIX = "dash:v1:";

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

/** The cache envelope: the typed data plus when it was computed. */
export interface CachedWidget {
  data: unknown;
  cachedAt: string;
}

export const widgetCacheKey = (suffix: string): string => `${KEY_PREFIX}${suffix}`;

export async function getCachedWidget(key: string): Promise<CachedWidget | null> {
  const redis = getClient();
  if (!redis) return null;
  try {
    const raw = await redis.get(key);
    return raw ? (JSON.parse(raw) as CachedWidget) : null;
  } catch {
    return null;
  }
}

export async function setCachedWidget(
  key: string,
  value: CachedWidget,
  ttlSeconds: number,
): Promise<void> {
  const redis = getClient();
  if (!redis) return;
  try {
    await redis.set(key, JSON.stringify(value), "EX", ttlSeconds);
  } catch {
    // best-effort — a failed cache write must not fail the request
  }
}
