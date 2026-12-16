import type { Redis } from "ioredis";
import { createRedisConnection } from "../queue/connection.js";

/**
 * Tiny server-side cache for resolved admin-sidebar badge counts (M21 T21.1).
 * Each badge is a single integer under a short TTL, shared across admins (a
 * badge count is org-wide, not per-admin). Like the other caches here it is a
 * pure optimization — every op degrades to a no-op if Redis is down (tests run
 * with no Redis), so the badge simply resolves live instead of crashing.
 */

const KEY_PREFIX = "nav:v1:badge:";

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

export async function getCachedNavBadge(key: string): Promise<number | null> {
  const redis = getClient();
  if (!redis) return null;
  try {
    const raw = await redis.get(`${KEY_PREFIX}${key}`);
    if (raw === null) return null;
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

export async function setCachedNavBadge(
  key: string,
  value: number,
  ttlSeconds: number,
): Promise<void> {
  const redis = getClient();
  if (!redis) return;
  try {
    await redis.set(`${KEY_PREFIX}${key}`, String(value), "EX", ttlSeconds);
  } catch {
    // best-effort — a failed cache write must not fail the request
  }
}
