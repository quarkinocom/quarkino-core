import type { Redis } from "ioredis";
import { createRedisConnection } from "../queue/connection.js";
import { bustCatalogFacets } from "./catalog-facets-cache.js";

/**
 * A tiny Redis-backed cache for assembled public taxonomy reads, over the same
 * Redis the queues use. Two key families per taxonomy key:
 *   `taxonomy:v2:<key>`         → the assembled active term tree
 *   `term:v2:<key>:<slug>[:sub]`→ a term page (breadcrumb + children + facets)
 * `bustTaxonomy(key)` drops every entry for a taxonomy (a `SCAN`+`DEL` over the
 * key prefix) on any taxonomy/term/assignment write. An answer is also filed
 * under the assets its terms' pictures are, as a menu is (`menu-cache.ts`), so a
 * write to a picture reaches it. `v2` since a picture came in every size. Pure optimization — every
 * op degrades gracefully to a no-op if Redis is unavailable.
 */

const TREE_PREFIX = "taxonomy:v2:";
const TERM_PREFIX = "term:v2:";
/** Where an input's taxonomies are filed: `taxdep:v1:<kind>:<id>` → the keys that rendered it. */
const DEP_PREFIX = "taxdep:v1:";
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

async function setStr(
  key: string,
  fullKey: string,
  value: string,
  dependencies: readonly string[],
): Promise<void> {
  const redis = getClient();
  if (!redis) return;
  try {
    const pipeline = redis.multi();
    pipeline.set(fullKey, value, "EX", TTL_SECONDS);
    for (const token of dependencies) {
      pipeline.sadd(`${DEP_PREFIX}${token}`, key);
      // It outlives the body: an index that expired first would stop invalidating.
      pipeline.expire(`${DEP_PREFIX}${token}`, TTL_SECONDS * 2);
    }
    await pipeline.exec();
  } catch {
    // best-effort
  }
}

export const getCachedTaxonomyTree = (key: string, locale: string) => getStr(treeKey(key, locale));
export const setCachedTaxonomyTree = (
  key: string,
  locale: string,
  value: string,
  dependencies: readonly string[],
) => setStr(key, treeKey(key, locale), value, dependencies);
export const getCachedTermPage = (key: string, suffix: string) => getStr(termKey(key, suffix));
export const setCachedTermPage = (
  key: string,
  suffix: string,
  value: string,
  dependencies: readonly string[],
) => setStr(key, termKey(key, suffix), value, dependencies);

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

/** Drop every cached answer that showed this input (`kind:id`), and the index entry with them. */
export async function bustTaxonomiesByDependency(token: string): Promise<void> {
  const redis = getClient();
  if (!redis) return;
  try {
    const keys = await redis.smembers(`${DEP_PREFIX}${token}`);
    if (keys.length === 0) return;
    for (const key of keys) await bustTaxonomy(key);
    await redis.del(`${DEP_PREFIX}${token}`);
  } catch {
    // best-effort — a failed invalidation is bounded by the TTL
  }
}
