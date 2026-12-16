import type { Redis } from "ioredis";
import { createRedisConnection } from "../queue/connection.js";
import type { MoneyCurrency } from "../money/money.js";

/**
 * Cache for the resolved currency registry (M29 T29.1) — every active currency
 * plus which one is the default. Read by any request that renders or computes
 * money, so it is cached whole under one key and **busted on any currency
 * write**. Like the sibling caches it is a pure optimization: every op degrades
 * to a no-op when Redis is unavailable (tests run without it), so currencies
 * simply resolve live from the database instead of failing.
 */

export interface CachedCurrencyConfig {
  currencies: MoneyCurrency[];
  /** The default currency's code, or null when the instance has none yet. */
  defaultCode: string | null;
}

const CACHE_KEY = "commerce:v1:currencies";

/** Short TTL — a write busts the key; this only bounds cross-instance staleness. */
export const CURRENCY_CONFIG_TTL_SECONDS = 60;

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

export async function getCachedCurrencyConfig(): Promise<CachedCurrencyConfig | null> {
  const redis = getClient();
  if (!redis) return null;
  try {
    const raw = await redis.get(CACHE_KEY);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      Array.isArray((parsed as CachedCurrencyConfig).currencies)
    ) {
      return parsed as CachedCurrencyConfig;
    }
    return null;
  } catch {
    return null;
  }
}

export async function setCachedCurrencyConfig(config: CachedCurrencyConfig): Promise<void> {
  const redis = getClient();
  if (!redis) return;
  try {
    await redis.set(CACHE_KEY, JSON.stringify(config), "EX", CURRENCY_CONFIG_TTL_SECONDS);
  } catch {
    // best-effort — a failed cache write must not fail the request
  }
}

export async function bustCurrencyConfigCache(): Promise<void> {
  const redis = getClient();
  if (!redis) return;
  try {
    await redis.del(CACHE_KEY);
  } catch {
    // best-effort
  }
}
