import type { Redis } from "ioredis";
import { createRedisConnection } from "../queue/connection.js";

/**
 * Cache for a content type's RESOLVED sale rules (M29 T29.3). Read on the cart,
 * checkout and catalog paths, so the whole resolved bundle is cached under one
 * key per type and busted on any write that could change it: the rules
 * themselves, the content type, a legacy commerce setting, or a feature toggle
 * (a disabled module changes which rules exist at all).
 *
 * Like its siblings this is a pure optimization — every op degrades to a no-op
 * when Redis is unavailable, so rules simply resolve live instead of failing.
 */

export interface CachedSaleRules {
  enabled: boolean;
  values: Record<string, unknown>;
  /** Which level each key came from — kept so the admin can see the fallback. */
  source: Record<string, "type" | "setting" | "default">;
}

const PREFIX = "sale:v1:";

/** Short TTL — writes bust the key; this only bounds cross-instance staleness. */
export const SALE_RULES_TTL_SECONDS = 60;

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

export async function getCachedSaleRules(typeKey: string): Promise<CachedSaleRules | null> {
  const redis = getClient();
  if (!redis) return null;
  try {
    const raw = await redis.get(PREFIX + typeKey);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      typeof (parsed as CachedSaleRules).enabled === "boolean"
    ) {
      return parsed as CachedSaleRules;
    }
    return null;
  } catch {
    return null;
  }
}

export async function setCachedSaleRules(typeKey: string, rules: CachedSaleRules): Promise<void> {
  const redis = getClient();
  if (!redis) return;
  try {
    await redis.set(PREFIX + typeKey, JSON.stringify(rules), "EX", SALE_RULES_TTL_SECONDS);
  } catch {
    // best-effort — a failed cache write must not fail the request
  }
}

/** Drop one type's bundle, or every type's when no key is given. */
export async function bustSaleRulesCache(typeKey?: string): Promise<void> {
  const redis = getClient();
  if (!redis) return;
  try {
    if (typeKey) {
      await redis.del(PREFIX + typeKey);
      return;
    }
    // A feature toggle changes every type's effective rule set at once.
    let cursor = "0";
    do {
      const [next, keys] = await redis.scan(cursor, "MATCH", `${PREFIX}*`, "COUNT", 200);
      cursor = next;
      if (keys.length > 0) await redis.del(...keys);
    } while (cursor !== "0");
  } catch {
    // best-effort
  }
}
