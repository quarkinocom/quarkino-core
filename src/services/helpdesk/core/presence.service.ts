import type { Redis } from "ioredis";
import { createBoundedRedisConnection } from "../../../lib/queue/connection.js";
import { logger } from "../../../lib/logger.js";
import { limitsApi } from "../../../modules/kernel/public/limits.js";
import { LimitReachedError } from "../../../utils/app-error.js";
import type { PresenceState } from "../../../models/helpdesk/admin-conversations.schemas.js";
import { publishViewers } from "../realtime/live.js";

/**
 * Which operators are attending a conversation (D-011 §5.5, #182 C5a):
 * `hd:attending:<conversationId>`, a Redis hash `userId → state`, written by
 * `POST /admin/helpdesk/conversations/{id}/presence`. Never in the database.
 *
 * **Each field lives 30 s.** Redis gives a hash field its own lifetime only
 * from 7.4 (`HEXPIRE`), and the instance promises Redis 7, so the lifetime is
 * written into the value instead: `<state>:<epoch ms>`. A read leaves out a
 * field older than {@link ATTENDING_TTL_SECONDS}, and the key itself expires
 * that long after the last write, so a conversation nobody looks at leaves
 * nothing behind. `left` removes the field at once.
 *
 * Best-effort, like every cache here: with Redis away, nothing is stored and
 * the request still succeeds. Who is looking is a hint for collision and push
 * suppression; nothing correct depends on it.
 */

/** How long a `viewing` or `typing` holds without being posted again. */
export const ATTENDING_TTL_SECONDS = 30;

/** One `POST …/presence` per operator per conversation in this many seconds (§5.6). */
export const PRESENCE_LIMIT = { limit: 1, windowSeconds: 2 } as const;

const keyOf = (conversationId: string) => `hd:attending:${conversationId}`;

let client: Redis | null | undefined;

function store(): Redis | null {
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

export interface Attending {
  userId: string;
  state: "viewing" | "typing";
  /** When it was last posted. */
  at: Date;
}

/**
 * Record one operator's attention, after the caller has resolved the
 * conversation through `findVisibleConversation`.
 *
 * `viewing` and `typing` are limited to one per {@link PRESENCE_LIMIT} per
 * operator and conversation (429 `helpdesk.rate_limited`). `left` is never
 * counted nor refused: a departure that was refused would show the operator
 * as looking for another 30 s.
 */
export async function setPresence(
  conversation: { id: string; organizationId: string },
  userId: string,
  state: PresenceState,
  now: number = Date.now(),
): Promise<void> {
  if (state !== "left") {
    const verdict = await limitsApi.hit(
      `helpdesk:presence:${userId}:${conversation.id}`,
      PRESENCE_LIMIT,
    );
    // The 429 `tooManyRequests` would build, with the key written here, where
    // the error-key scan reads it (the seam is declared for modules outside the core).
    if (!verdict.allowed) {
      throw new LimitReachedError(verdict.retryAfterSeconds, {
        messageKey: "helpdesk.rate_limited",
      });
    }
  }

  const redis = store();
  if (redis) {
    const key = keyOf(conversation.id);
    try {
      if (state === "left") {
        await redis.hdel(key, userId);
      } else {
        await redis
          .multi()
          .hset(key, userId, `${state}:${now}`)
          .expire(key, ATTENDING_TTL_SECONDS)
          .exec();
      }
    } catch (error) {
      logger.warn({ err: error, conversationId: conversation.id }, "helpdesk presence not stored");
    }
  }

  // #183 D7: the whole set, to the desk by id and to the requester by name
  // (`helpdesk.deskLive`, `helpdesk.threadLive`); best effort, never a throw.
  await publishViewers(conversation, await attendingOf(conversation.id, now));
}

/**
 * Who is attending a conversation at `now`: the fields posted in the last
 * {@link ATTENDING_TTL_SECONDS}. The read C9's `viewers` event and the push
 * suppression make. Empty with Redis away.
 */
export async function attendingOf(
  conversationId: string,
  now: number = Date.now(),
): Promise<Attending[]> {
  const redis = store();
  if (!redis) return [];
  let fields: Record<string, string>;
  try {
    fields = await redis.hgetall(keyOf(conversationId));
  } catch {
    return [];
  }
  const out: Attending[] = [];
  for (const [userId, value] of Object.entries(fields)) {
    const [state, stamp] = value.split(":");
    const at = Number(stamp);
    if (state !== "viewing" && state !== "typing") continue;
    if (!Number.isFinite(at) || now - at >= ATTENDING_TTL_SECONDS * 1000) continue;
    out.push({ userId, state, at: new Date(at) });
  }
  return out.sort((a, b) => a.userId.localeCompare(b.userId));
}
