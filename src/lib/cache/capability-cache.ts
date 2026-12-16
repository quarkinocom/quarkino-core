import type { Redis } from "ioredis";
import { createRedisConnection } from "../queue/connection.js";

/**
 * Per-user cache of the resolved capability set (M33 T33.1b).
 *
 * Every admin request asks "what may this user do", and answering it from rows
 * means a join on each one — so it is cached. Unlike the sibling caches this one
 * is an **authorisation** answer, which changes the rules:
 *
 * - A stale positive is a hole, not a slow page. The TTL is a backstop, never
 *   the mechanism: every write to a role, a grant or an assignment busts the
 *   affected users explicitly, so the very next request is evaluated against the
 *   new grants.
 * - It still degrades to a no-op when Redis is unavailable, exactly like its
 *   siblings — an outage must mean "resolve from the database each time", never
 *   "fail closed on every admin request" and never "keep serving an old answer".
 *
 * `expiresAt` is accepted although nothing sets one yet. Time-bounded grants
 * (IDEA-33.3, #150) are approved for M34, and the expensive half of that feature
 * is not the expiry — it is discovering that an expired grant survived in a warm
 * key. Clamping the TTL now costs three lines; retrofitting it costs a hunt.
 */

// \u{1F534} v2, because #989 changed the SHAPE of what is stored: entries now carry
// `capability@scope`, not a bare capability. A rolling deploy would otherwise
// have one build writing the scoped form and another reading it as a capability
// name, which `KNOWN` would reject \u2014 dropping the grant entirely. Narrow rather
// than wide, so not a hole, but a build that intermittently forgets what an
// operator may do is not a state worth allowing for a one-character change.
const KEY_PREFIX = "caps:v2:";

/** Short on purpose: the bust is the mechanism, this only bounds the damage. */
const TTL_SECONDS = 60;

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

export const capabilityKey = (userId: string) => `${KEY_PREFIX}${userId}`;

export async function getCachedCapabilities(userId: string): Promise<string[] | null> {
  const redis = getClient();
  if (!redis) return null;
  try {
    const raw = await redis.get(capabilityKey(userId));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as string[]) : null;
  } catch {
    return null;
  }
}

/**
 * Cache a resolved set. When any grant in it expires sooner than the standard
 * TTL, the entry expires with it rather than outliving the grant.
 */
export async function setCachedCapabilities(
  userId: string,
  capabilities: readonly string[],
  options?: { expiresAt?: Date | null },
): Promise<void> {
  const redis = getClient();
  if (!redis) return;
  try {
    await redis.set(
      capabilityKey(userId),
      JSON.stringify(capabilities),
      "EX",
      effectiveTtlSeconds(options?.expiresAt ?? null),
    );
  } catch {
    // best-effort — a failed cache write must not fail the request
  }
}

/** The TTL to use: the standard one, or less when a grant expires before it. */
export function effectiveTtlSeconds(expiresAt: Date | null, now: Date = new Date()): number {
  if (!expiresAt) return TTL_SECONDS;
  const seconds = Math.floor((expiresAt.getTime() - now.getTime()) / 1000);
  if (seconds <= 0) return 1; // already expired: keep it only long enough to be replaced
  return Math.min(TTL_SECONDS, seconds);
}

/** Drop one user's answer. Called on every write that could change it. */
export async function bustUserCapabilities(userId: string): Promise<void> {
  const redis = getClient();
  if (!redis) return;
  try {
    await redis.del(capabilityKey(userId));
  } catch {
    // best-effort
  }
}

export async function bustManyUserCapabilities(userIds: readonly string[]): Promise<void> {
  const redis = getClient();
  if (!redis || userIds.length === 0) return;
  try {
    await redis.del(...userIds.map(capabilityKey));
  } catch {
    // best-effort
  }
}
