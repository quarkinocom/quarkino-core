import type { Redis } from "ioredis";
import { createRedisConnection } from "../queue/connection.js";
import { IMPERSONATION_TOKEN_TTL } from "../../config/constants.js";
import { parseDurationToMs } from "../../utils/duration.js";

/**
 * Ending an impersonation before its token expires (M34 T34.1b).
 *
 * The token is stateless — it IS the session — so "stop" cannot revoke a row.
 * What is recorded instead is a moment: the second at which an operator's
 * impersonations ended. Any impersonation token they hold that was issued at or
 * before that second is dead.
 *
 * ## Why per OPERATOR rather than per session
 *
 * All three ways an impersonation must end want exactly this: the operator
 * pressed stop, the operator logged out (T34.1d), or the operator's right was
 * revoked or expired (T34.1d). Each of them means "everything this person is
 * currently doing as somebody else stops now", and one marker answers all three.
 * A per-session id would need a fourth claim in the token and three call sites
 * that each remember to enumerate.
 *
 * ## It fails CLOSED, and that is the deliberate part
 *
 * Every other cache here degrades to "answer from the database" when Redis is
 * away. This one cannot: the database holds nothing to fall back to, and the
 * question is "has this session been stopped?" — for which the safe wrong answer
 * is YES. An operator who cannot impersonate during a Redis outage still has
 * their own admin access; a stopped impersonation that keeps working for ten
 * more minutes is an open door with somebody else's name on it.
 *
 * ## Seconds, and which way the boundary leans
 *
 * A JWT's `iat` is in seconds, so the comparison cannot be finer than that. It
 * uses `iat <= stoppedAt`, which means an impersonation restarted inside the
 * same second as a stop is refused and has to be retried a moment later. That is
 * an annoyance in one direction and a hole in the other, so the boundary leans
 * towards refusing.
 */

const KEY_PREFIX = "imp:stopped:";

/**
 * How long the marker outlives the stop.
 *
 * Exactly the token's own lifetime: after that, no token issued before the stop
 * could still verify, so the marker has nothing left to say.
 */
const TTL_SECONDS = Math.ceil(parseDurationToMs(IMPERSONATION_TOKEN_TTL) / 1000);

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

export const impersonationStopKey = (operatorId: string) => `${KEY_PREFIX}${operatorId}`;

/**
 * Record that this operator's impersonations have ended.
 *
 * Returns whether it was recorded. A caller that is REFUSING something on the
 * strength of this — stop, logout, revocation — must not report success when it
 * could not be written.
 */
export async function markImpersonationsStopped(
  operatorId: string,
  now: Date = new Date(),
): Promise<boolean> {
  const redis = getClient();
  if (!redis) return false;
  try {
    await redis.set(
      impersonationStopKey(operatorId),
      String(Math.floor(now.getTime() / 1000)),
      "EX",
      TTL_SECONDS,
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Is an impersonation token issued at `issuedAtSeconds` by this operator still
 * live?
 *
 * `false` when Redis cannot answer — see the note above.
 */
export async function isImpersonationLive(
  operatorId: string,
  issuedAtSeconds: number | undefined,
): Promise<boolean> {
  const redis = getClient();
  if (!redis) return false;
  // A token with no `iat` cannot be placed relative to a stop, so it cannot be
  // shown to be live.
  if (typeof issuedAtSeconds !== "number") return false;
  try {
    const raw = await redis.get(impersonationStopKey(operatorId));
    if (!raw) return true;
    const stoppedAt = Number(raw);
    if (!Number.isFinite(stoppedAt)) return true;
    return issuedAtSeconds > stoppedAt;
  } catch {
    return false;
  }
}

/** Test seam: forget the memoised client so a suite can swap the connection. */
export function resetImpersonationCacheClient(): void {
  client = undefined;
}
