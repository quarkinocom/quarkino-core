import type { Redis } from "ioredis";
import { createRedisConnection } from "../queue/connection.js";

/**
 * A tiny Redis-backed cache for resolved redirects (M47 T47.1d), in the shape
 * of its siblings: keyed `redirect:v1:<path>` with a TTL safety net, busted
 * explicitly on every write, and degrading to a no-op when Redis is
 * unavailable — an outage means each 404 asks the database, never that a stale
 * destination keeps being served forever.
 *
 * ## A MISS is cached too, and that is the point
 *
 * The overwhelming majority of 404s are not redirects: a scanner asking for
 * `/wp-login.php` should not put a database query behind every one of its
 * requests. So a negative answer is cached as well, under a shorter TTL — long
 * enough to absorb a scan, short enough that a redirect an operator has just
 * created starts working promptly even if the bust were somehow missed.
 */

const KEY_PREFIX = "redirect:v1:";

/** A hit: busted explicitly on write, so this only bounds the damage. */
const TTL_SECONDS = 3600;

/**
 * A miss. Shorter, because a miss is the answer most likely to become wrong —
 * an operator creating a redirect turns "no" into "yes" for that exact path.
 * The bust on write still handles it; this is the backstop behind the backstop.
 */
const MISS_TTL_SECONDS = 60;

/**
 * The stored marker for "there is no redirect here".
 *
 * A sentinel string rather than an empty value, because an empty value and a
 * missing key are the same thing to Redis, and the whole point of caching a
 * miss is being able to tell them apart.
 */
const MISS_MARKER = "__none__";

export interface CachedRedirect {
  target: string;
  statusCode: number;
  /**
   * The rules the answer passed through, so serving it from the cache still counts
   * a hit on each (F-414). Absent on an entry cached before this field existed.
   */
  ids?: string[];
}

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

const keyFor = (path: string) => `${KEY_PREFIX}${path}`;

/**
 * `undefined` = not cached; `null` = cached as "there is no redirect here".
 *
 * The three-way answer is what makes caching a miss possible at all — a
 * two-way one cannot tell "we have not looked" from "we looked and found
 * nothing".
 */
export async function getCachedRedirect(path: string): Promise<CachedRedirect | null | undefined> {
  const redis = getClient();
  if (!redis) return undefined;
  try {
    const raw = await redis.get(keyFor(path));
    if (raw === null) return undefined;
    if (raw === MISS_MARKER) return null;
    return JSON.parse(raw) as CachedRedirect;
  } catch {
    return undefined;
  }
}

export async function setCachedRedirect(path: string, value: CachedRedirect | null): Promise<void> {
  const redis = getClient();
  if (!redis) return;
  try {
    await redis.set(
      keyFor(path),
      value === null ? MISS_MARKER : JSON.stringify(value),
      "EX",
      value === null ? MISS_TTL_SECONDS : TTL_SECONDS,
    );
  } catch {
    // best-effort — a failed cache write must not fail the request
  }
}

/**
 * Drop every cached redirect.
 *
 * Deliberately coarse. A redirect write can change the answer for paths OTHER
 * than the one edited — collapsing a chain moves where an unrelated source
 * points, and a new redirect turns a cached miss into a hit — so busting only
 * the edited key would leave a stale hop behind. Redirect writes are rare and
 * 404s are cheap to rebuild, which makes the blunt instrument the correct one.
 */
export async function bustRedirects(): Promise<void> {
  const redis = getClient();
  if (!redis) return;
  try {
    const keys = await redis.keys(`${KEY_PREFIX}*`);
    if (keys.length > 0) await redis.del(...keys);
  } catch {
    // best-effort — a failed invalidation is bounded by the TTL
  }
}
