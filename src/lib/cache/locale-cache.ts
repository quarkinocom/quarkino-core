import type { Redis } from "ioredis";
import { createBoundedRedisConnection } from "../queue/connection.js";

/**
 * Tiny server-side cache for the resolved locale config (M27 T27.1) — the
 * enabled set + the default locale. Read on the negotiation hot path of nearly
 * every request, so it's cached whole under one key with a short TTL and
 * **busted on any change to the `locales` settings group**. Like the other
 * caches here it is a pure optimization — every op degrades to a no-op if Redis
 * is down (tests run with no Redis), so locales simply resolve live from
 * Settings instead of crashing.
 */

export interface CachedLocaleConfig {
  enabled: string[];
  default: string;
}

const CACHE_KEY = "i18n:v1:locale-config";

/** Short TTL — a settings change busts the key; this only bounds cross-instance staleness. */
export const LOCALE_CONFIG_TTL_SECONDS = 60;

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

export async function getCachedLocaleConfig(): Promise<CachedLocaleConfig | null> {
  const redis = getClient();
  if (!redis) return null;
  try {
    const raw = await redis.get(CACHE_KEY);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      Array.isArray((parsed as CachedLocaleConfig).enabled) &&
      typeof (parsed as CachedLocaleConfig).default === "string"
    ) {
      return parsed as CachedLocaleConfig;
    }
    return null;
  } catch {
    return null;
  }
}

export async function setCachedLocaleConfig(config: CachedLocaleConfig): Promise<void> {
  const redis = getClient();
  if (!redis) return;
  try {
    await redis.set(CACHE_KEY, JSON.stringify(config), "EX", LOCALE_CONFIG_TTL_SECONDS);
  } catch {
    // best-effort — a failed cache write must not fail the request
  }
}

export async function bustLocaleConfigCache(): Promise<void> {
  const redis = getClient();
  if (!redis) return;
  try {
    await redis.del(CACHE_KEY);
  } catch {
    // best-effort
  }
}
