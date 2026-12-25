import type { Redis } from "ioredis";
import { createBoundedRedisConnection } from "../../../lib/queue/connection.js";
import { logger } from "../../../lib/logger.js";
import { limitsApi } from "../../../modules/kernel/public/limits.js";
import { LimitReachedError } from "../../../utils/app-error.js";

/**
 * Whether an operator is reachable in an organisation (#182 C8, D-011 §5.5):
 * `hd:presence:<orgId>:<userId>`, a Redis key each heartbeat writes with a
 * lifetime of {@link HEARTBEAT_TTL_SECONDS}. Never in the database, and nothing
 * is written when it expires: a key that has run out reads as absent, which is
 * what makes it work across any number of API processes.
 *
 * Not who is looking at a conversation: that is `core/presence.service.ts`
 * (`hd:attending:<conversationId>`, #182 C5a).
 *
 * Best-effort, like every cache here: with Redis away a heartbeat stores
 * nothing and still answers, and every operator reads as absent, so routing
 * hands nothing out and the queue waits for a claim. Nothing is lost: the
 * conversations stay in their teams' queues.
 */

/**
 * How long one heartbeat keeps an operator present: 75 s, two and a half
 * intervals (D-011 §5.5). A browser throttles the timers of a tab in the
 * background to about one a minute, so a shorter life drops a present
 * operator whose desk tab is merely hidden.
 */
export const HEARTBEAT_TTL_SECONDS = 75;

/**
 * At most one heartbeat per operator and organisation in this window (429
 * `helpdesk.heartbeat_too_frequent`). Well under the interval, so a client
 * beating every {@link HEARTBEAT_INTERVAL_SECONDS}, or two tabs, or a throttled
 * timer catching up, is never refused across the edge of a fixed window.
 */
export const HEARTBEAT_LIMIT = { limit: 1, windowSeconds: 10 } as const;

/** The cadence a client is told to keep: a beat may be lost, or late by a throttled minute. */
export const HEARTBEAT_INTERVAL_SECONDS = 30;

export const presenceKey = (organizationId: string, userId: string) =>
  `hd:presence:${organizationId}:${userId}`;

let client: Redis | null | undefined;

/** The connection the presence keys are kept on; null when Redis cannot be reached. */
export function presenceStore(): Redis | null {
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

export interface Heartbeat {
  /** True when the operator was absent before this beat: they have just become reachable. */
  arrived: boolean;
}

/**
 * Record one heartbeat. Limited to one per {@link HEARTBEAT_LIMIT} (429
 * `helpdesk.heartbeat_too_frequent`, with `Retry-After`). Answers whether the operator
 * was absent before it, which is when routing is asked to look again.
 */
export async function beat(
  organizationId: string,
  userId: string,
  now: number = Date.now(),
): Promise<Heartbeat> {
  const verdict = await limitsApi.hit(
    `helpdesk:heartbeat:${organizationId}:${userId}`,
    HEARTBEAT_LIMIT,
  );
  if (!verdict.allowed) {
    throw new LimitReachedError(verdict.retryAfterSeconds, {
      messageKey: "helpdesk.heartbeat_too_frequent",
    });
  }
  const redis = presenceStore();
  if (!redis) return { arrived: false };
  try {
    // `GET` returns what was there before the write: absent means they arrived.
    const before = await redis.set(
      presenceKey(organizationId, userId),
      String(now),
      "EX",
      HEARTBEAT_TTL_SECONDS,
      "GET",
    );
    return { arrived: before === null };
  } catch (error) {
    logger.warn({ err: error, organizationId }, "helpdesk heartbeat not stored");
    return { arrived: false };
  }
}

/** When each present operator last beat, by `userId`; an absent one is missing. One `MGET`. */
export async function presentAmong(
  organizationId: string,
  userIds: readonly string[],
): Promise<Map<string, Date>> {
  const out = new Map<string, Date>();
  const redis = presenceStore();
  if (!redis || userIds.length === 0) return out;
  let values: (string | null)[];
  try {
    values = await redis.mget(...userIds.map((id) => presenceKey(organizationId, id)));
  } catch {
    return out;
  }
  userIds.forEach((id, index) => {
    const at = Number(values[index]);
    if (values[index] !== null && Number.isFinite(at)) out.set(id, new Date(at));
  });
  return out;
}

/** When the operator last beat, while that keeps them present; null when absent. */
export async function lastHeartbeat(organizationId: string, userId: string): Promise<Date | null> {
  return (await presentAmong(organizationId, [userId])).get(userId) ?? null;
}

// --- who gave a conversation back --------------------------------------------

/**
 * How long a conversation given back stays out of its releaser's reach for
 * routing: ten minutes. Long enough that neither the release's own pass nor
 * the 30 s sweep hands it straight back, even when the releaser is the only
 * one available; short enough that a queue nobody else works is not starved.
 */
export const RELEASE_HOLD_SECONDS = 600;

export const routeNotKey = (conversationId: string) => `hd:route-not:${conversationId}`;

/**
 * Remember that `userId` gave `conversationId` back (#182 C8). Best-effort:
 * with Redis away nothing is remembered, and only the release's own pass
 * (which carries `notTo`) leaves them out.
 */
export async function rememberReleaser(conversationId: string, userId: string): Promise<void> {
  const redis = presenceStore();
  if (!redis) return;
  try {
    await redis.set(routeNotKey(conversationId), userId, "EX", RELEASE_HOLD_SECONDS);
  } catch (error) {
    logger.warn({ err: error, conversationId }, "helpdesk releaser not remembered");
  }
}

/** Who gave each of these conversations back within the hold, by conversation id. One `MGET`. */
export async function releasersOf(
  conversationIds: readonly string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const redis = presenceStore();
  if (!redis || conversationIds.length === 0) return out;
  let values: (string | null)[];
  try {
    values = await redis.mget(...conversationIds.map(routeNotKey));
  } catch {
    return out;
  }
  conversationIds.forEach((id, index) => {
    const userId = values[index];
    if (userId) out.set(id, userId);
  });
  return out;
}
