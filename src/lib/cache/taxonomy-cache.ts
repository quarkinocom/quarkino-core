import type { Redis } from "ioredis";
import { createRedisConnection } from "../queue/connection.js";
import { bustCatalogFacets } from "./catalog-facets-cache.js";

/**
 * A tiny Redis-backed cache for assembled public taxonomy reads, over the same
 * Redis the queues use. Two key families per taxonomy key:
 *   `taxonomy:v1:<key>`         → the assembled active term tree
 *   `term:v1:<key>:<slug>[:sub]`→ a term page (breadcrumb + children + facets)
 * `bustTaxonomy(key)` drops every entry for a taxonomy (a `SCAN`+`DEL` over the
 * key prefix) on any taxonomy/term/assignment write. Pure optimization — every
 * op degrades gracefully to a no-op if Redis is unavailable.
 */

const TREE_PREFIX = "taxonomy:v1:";
const TERM_PREFIX = "term:v1:";
const TTL_SECONDS = 3600;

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

// Both keys include the locale so per-locale taxonomy reads never bleed (M28 D2).
const treeKey = (key: string, locale: string) => `${TREE_PREFIX}${key}:${locale}`;
const termKey = (key: string, suffix: string) => `${TERM_PREFIX}${key}:${suffix}`;

async function getStr(fullKey: string): Promise<string | null> {
  const redis = getClient();
  if (!redis) return null;
  try {
    return await redis.get(fullKey);
  } catch {
    return null;
  }
}

async function setStr(fullKey: string, value: string): Promise<void> {
  const redis = getClient();
  if (!redis) return;
  try {
    await redis.set(fullKey, value, "EX", TTL_SECONDS);
  } catch {
    // best-effort
  }
}

export const getCachedTaxonomyTree = (key: string, locale: string) => getStr(treeKey(key, locale));
export const setCachedTaxonomyTree = (key: string, locale: string, value: string) =>
  setStr(treeKey(key, locale), value);
export const getCachedTermPage = (key: string, suffix: string) => getStr(termKey(key, suffix));
export const setCachedTermPage = (key: string, suffix: string, value: string) =>
  setStr(termKey(key, suffix), value);

/** Drop every cached entry for a taxonomy key (tree + all its term pages). */
export async function bustTaxonomy(key: string): Promise<void> {
  // The facets name and count the categories (#64), so they go with the tree.
  await bustCatalogFacets();
  const redis = getClient();
  if (!redis) return;
  try {
    const patterns = [`${TREE_PREFIX}${key}:*`, `${TERM_PREFIX}${key}:*`];
    for (const pattern of patterns) {
      let cursor = "0";
      do {
        const [next, keys] = await redis.scan(cursor, "MATCH", pattern, "COUNT", 100);
        cursor = next;
        if (keys.length > 0) await redis.del(...keys);
      } while (cursor !== "0");
    }
  } catch {
    // best-effort — a failed invalidation is bounded by the TTL
  }
}
