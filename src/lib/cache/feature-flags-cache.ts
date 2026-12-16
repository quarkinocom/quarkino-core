import type { Redis } from "ioredis";
import { createRedisConnection } from "../queue/connection.js";

/**
 * Tiny server-side cache for the stored feature flags (M23 T23.2). The map
 * is small and read on nearly every request (route gating + surface filtering),
 * so it's cached whole under one key with a short TTL and **busted on any
 * toggle**. Like the other caches here it is a pure optimization — every op
 * degrades to a no-op if Redis is down (tests run with no Redis), so flags
 * simply resolve live from the DB instead of crashing.
 *
 * It holds the STORED rows, key → enabled, and not the resolved map (v2, M70
 * T70.6). Which features exist is decided per app by its modules, and this key
 * is shared by every app and process on the Redis; a resolved map cached by an
 * app without commerce would have read as "every commerce feature off" to one
 * with it. The names below kept "states" so the doubles that stub them by name
 * did not all have to change.
 */

const CACHE_KEY = "features:v2:stored";

/** Short TTL — a toggle busts the key, this only bounds cross-instance staleness. */
export const FEATURE_FLAGS_TTL_SECONDS = 30;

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

export async function getCachedFeatureStates(): Promise<Record<string, boolean> | null> {
  const redis = getClient();
  if (!redis) return null;
  try {
    const raw = await redis.get(CACHE_KEY);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, boolean>)
      : null;
  } catch {
    return null;
  }
}

export async function setCachedFeatureStates(states: Record<string, boolean>): Promise<void> {
  const redis = getClient();
  if (!redis) return;
  try {
    await redis.set(CACHE_KEY, JSON.stringify(states), "EX", FEATURE_FLAGS_TTL_SECONDS);
  } catch {
    // best-effort — a failed cache write must not fail the request
  }
}

export async function bustFeatureStatesCache(): Promise<void> {
  const redis = getClient();
  if (!redis) return;
  try {
    await redis.del(CACHE_KEY);
  } catch {
    // best-effort
  }
}
