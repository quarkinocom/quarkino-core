import type { Redis } from "ioredis";
import { createRedisConnection } from "../queue/connection.js";

/**
 * A tiny Redis-backed cache for assembled public menus, over the same Redis the
 * queues use. Keyed `menu:v3:<slug>` with a TTL safety net; every admin write to
 * a menu (or its items) busts that key via `bustMenu`. The cache is a pure
 * optimization — every operation degrades gracefully to a no-op if Redis is
 * unavailable, so a Redis outage just means each read rebuilds from the DB.
 *
 * A menu is also filed under the inputs it RENDERED, which are the kernel's
 * (an icon's asset), in a reverse index written beside the body (M76 T76.2,
 * #1319): the page cache's model (M46 T46.3b). A write to one of them reaches
 * the menus that showed it through `bustMenusByDependency`, without the writer
 * asking content's tables which ones did.
 */

// `v2` since the reverse index (#1319): a menu cached before it existed is
// filed under nothing, so an asset's bust could not find it. The old keys are
// never read again and expire within the hour. `v3` since an icon came in every size.
const KEY_PREFIX = "menu:v3:";
/** Where an input's menus are filed: `menudep:v1:<kind>:<id>` → the slugs that rendered it. */
const DEP_PREFIX = "menudep:v1:";
const TTL_SECONDS = 3600; // safety net; writes bust explicitly

let client: Redis | null | undefined;

function getClient(): Redis | null {
  if (client === undefined) {
    try {
      client = createRedisConnection();
      // Swallow connection errors so a down Redis never crashes a request.
      client.on("error", () => {});
    } catch {
      client = null;
    }
  }
  return client;
}

const keyFor = (slug: string) => `${KEY_PREFIX}${slug}`;

export async function getCachedMenu(slug: string): Promise<string | null> {
  const redis = getClient();
  if (!redis) return null;
  try {
    return await redis.get(keyFor(slug));
  } catch {
    return null;
  }
}

/**
 * Store a menu and file it under every input it rendered (`kind:id` tokens,
 * `dependencyToken` in `content-page-cache.ts`), in one round trip: a menu
 * cannot be cached without what it showed being recorded.
 */
export async function setCachedMenu(
  slug: string,
  value: string,
  dependencies: readonly string[] = [],
): Promise<void> {
  const redis = getClient();
  if (!redis) return;
  try {
    const pipeline = redis.multi();
    pipeline.set(keyFor(slug), value, "EX", TTL_SECONDS);
    for (const token of dependencies) {
      pipeline.sadd(`${DEP_PREFIX}${token}`, slug);
      // The index outlives the body, as the page index does: a few dead slugs
      // cost a wasted delete, and an index that expired FIRST would silently
      // stop invalidating.
      pipeline.expire(`${DEP_PREFIX}${token}`, TTL_SECONDS * 2);
    }
    await pipeline.exec();
  } catch {
    // best-effort — a failed cache write must not fail the request
  }
}

export async function bustMenu(slug: string): Promise<void> {
  const redis = getClient();
  if (!redis) return;
  try {
    await redis.del(keyFor(slug));
  } catch {
    // best-effort — a failed invalidation is bounded by the TTL
  }
}

/**
 * Drop every cached menu that rendered this input (#1319), and the index entry
 * with them: each re-files itself on its next assembly. Returns how many.
 *
 * #935 was the write that forgot the menus: deleting an asset dropped the pages
 * that showed it and left the navigation serving its URL for the TTL.
 */
export async function bustMenusByDependency(token: string): Promise<number> {
  const redis = getClient();
  if (!redis) return 0;
  const indexKey = `${DEP_PREFIX}${token}`;
  try {
    const slugs = await redis.smembers(indexKey);
    if (slugs.length === 0) return 0;
    for (const slug of slugs) await bustMenu(slug);
    await redis.del(indexKey);
    return slugs.length;
  } catch {
    // best-effort — a failed invalidation is bounded by the TTL
    return 0;
  }
}
