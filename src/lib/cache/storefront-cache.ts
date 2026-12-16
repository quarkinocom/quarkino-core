import type { Redis } from "ioredis";
import { createRedisConnection } from "../queue/connection.js";

/**
 * Cache for storefront-key resolution (#1106): key → the organisation it names.
 *
 * Read by every public request that sends `x-storefront-key`, so a lookup per
 * request would be a query per page view. Only a LIVE key is cached; an unknown
 * one is not, so a client spraying random keys cannot fill the cache. A revoke
 * busts its key, and the shared Redis carries that to every API instance at
 * once. The TTL bounds only what a missed bust could leave behind.
 *
 * Like the sibling caches, every op degrades to a no-op when Redis is
 * unavailable, and resolution falls back to the database.
 */

export interface CachedStorefront {
  keyId: string;
  organizationId: string;
  organizationKey: string;
  isRoot: boolean;
}

const KEY_PREFIX = "storefront:v1:";

/** Short: a revoke busts the key, and this bounds only a missed bust. */
export const STOREFRONT_TTL_SECONDS = 60;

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

export async function getCachedStorefront(key: string): Promise<CachedStorefront | null> {
  const redis = getClient();
  if (!redis) return null;
  try {
    const raw = await redis.get(`${KEY_PREFIX}${key}`);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      typeof (parsed as CachedStorefront).organizationId === "string" &&
      typeof (parsed as CachedStorefront).keyId === "string"
    ) {
      return parsed as CachedStorefront;
    }
    return null;
  } catch {
    return null;
  }
}

export async function setCachedStorefront(key: string, value: CachedStorefront): Promise<void> {
  const redis = getClient();
  if (!redis) return;
  try {
    await redis.set(`${KEY_PREFIX}${key}`, JSON.stringify(value), "EX", STOREFRONT_TTL_SECONDS);
  } catch {
    // A missed write costs one query on the next request, nothing more.
  }
}

export async function bustCachedStorefront(key: string): Promise<void> {
  const redis = getClient();
  if (!redis) return;
  try {
    await redis.del(`${KEY_PREFIX}${key}`);
  } catch {
    // Bounded by STOREFRONT_TTL_SECONDS.
  }
}
