import type { Redis } from "ioredis";
import { createRedisConnection } from "../queue/connection.js";

/**
 * Cache for a customer's RESOLVED entitlements (M48 T48.2a).
 *
 * Read on every gated content, media and catalogue path, so the whole resolved
 * set is cached under one key per person and busted on any write that could
 * change it — an activation, an expiry, a cancellation, a suspension, a plan's
 * entitlements being edited, or a quota running out.
 *
 * ## Why the TTL is short even though every write busts the key
 *
 * A cached AUTHORISATION decision that outlives a revocation is access granted
 * after it was taken away, which is the risk T48.2a AC3 names. Busting on write
 * is the control; the TTL is the backstop for the case the bust did not happen
 * — a Redis blip, a write path added later that forgets. Sixty seconds is short
 * enough that the worst case is a minute of access somebody just lost, and long
 * enough that a listing of fifty gated entries costs one lookup.
 *
 * Like its siblings this is a pure optimisation: every op degrades to a no-op
 * when Redis is unavailable, so entitlements resolve live instead of failing.
 * That direction matters here — failing OPEN would serve gated content to
 * everybody, so the degradation must be "ask the database", never "assume yes".
 */

const PREFIX = "entitle:v1:";

/** Short, for the reason in the header: this is a cached authorisation decision. */
export const ENTITLEMENT_TTL_SECONDS = 60;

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

/**
 * One active subscription, reduced to what deciding entitlement needs.
 *
 * The ROWS are cached, never the resolved keys — and that distinction is a bug
 * this file already had once. Caching the keys makes the cached value a
 * function of the CLOCK as well as of the data: a set resolved at 10:00 is
 * wrong at 10:01 if a term ended in between, and a caller asking about a
 * different moment (a scheduled job, a preview, a test) would get the answer
 * for the moment the cache was filled. Caching the rows keeps the query saved
 * and leaves every time-dependent decision live.
 */
export interface CachedSubscriptionRow {
  status: string;
  /**
   * The organisation whose plan this is.
   *
   * Cached WITH the row rather than baked into the cache key, so one entry per
   * person serves every organisation and narrowing is a pure filter. The
   * alternative — a key per (person, organisation) — would multiply the entries
   * and, worse, make the un-narrowed read a different key that could go stale
   * separately from the narrowed ones.
   */
  organizationId: string;
  /** The plan's own grace in days (F-524); absent in an entry written before it, which means the default. */
  graceDays?: number | null;
  /** What is left of a metered allowance, and the plan's allowance. Null when unmetered. */
  quotaRemaining: number | null;
  quotaAmount: number | null;
  /** ISO strings — this goes through JSON, and a Date does not survive it. */
  startsAt: string;
  endsAt: string | null;
  graceEndsAt: string | null;
  entitlements: string[];
}

function isRow(value: unknown): value is CachedSubscriptionRow {
  if (typeof value !== "object" || value === null) return false;
  const row = value as CachedSubscriptionRow;
  return (
    typeof row.status === "string" &&
    typeof row.organizationId === "string" &&
    (row.quotaRemaining === null || typeof row.quotaRemaining === "number") &&
    (row.quotaAmount === null || typeof row.quotaAmount === "number") &&
    typeof row.startsAt === "string" &&
    (row.endsAt === null || typeof row.endsAt === "string") &&
    (row.graceEndsAt === null || typeof row.graceEndsAt === "string") &&
    Array.isArray(row.entitlements) &&
    row.entitlements.every((k) => typeof k === "string")
  );
}

/** This person's active subscriptions, or null when nothing is cached. */
export async function getCachedEntitlements(
  userId: string,
): Promise<CachedSubscriptionRow[] | null> {
  const redis = getClient();
  if (!redis) return null;
  try {
    const raw = await redis.get(PREFIX + userId);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.every(isRow) ? parsed : null;
  } catch {
    return null;
  }
}

export async function setCachedEntitlements(
  userId: string,
  rows: CachedSubscriptionRow[],
): Promise<void> {
  const redis = getClient();
  if (!redis) return;
  try {
    await redis.set(PREFIX + userId, JSON.stringify(rows), "EX", ENTITLEMENT_TTL_SECONDS);
  } catch {
    // best-effort — a failed cache write must not fail the request
  }
}

/**
 * Drop one person's set, or everybody's when no id is given.
 *
 * The second form is for a PLAN change: editing what a plan confers changes the
 * answer for every subscriber at once, and enumerating them to bust one key
 * each would be a query whose size is the customer base.
 */
export async function bustEntitlements(userId?: string): Promise<void> {
  const redis = getClient();
  if (!redis) return;
  try {
    if (userId) {
      await redis.del(PREFIX + userId);
      return;
    }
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
