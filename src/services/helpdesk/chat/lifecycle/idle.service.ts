import type { FastifyBaseLogger } from "fastify";
import { logger as processLogger } from "../../../../lib/logger.js";
import {
  findEndedChatConversations,
  findQuietSessions,
  inChatTransaction,
  lastChatEndedAt,
  lockChatConversation,
  lockLiveSession,
  stampIdleWarning,
  type ChatSessionRow,
  type LockedChatConversation,
} from "../../../../repositories/helpdesk/chat-lifecycle.repository.js";
import { closeConversation } from "../../../../repositories/helpdesk/ticket.repository.js";
import { appendMessageInTransaction, type HelpdeskMessageRow } from "../../core/message.service.js";
import { publishAndMark } from "../../realtime/republish.js";
import { publishConversationChanged } from "../../realtime/state-events.js";
import { endChatInTransaction, settleChatEnd } from "./end.service.js";
import { chatTimingsOf, SHORTEST_WARN_AFTER_MS, type ChatTimings } from "./settings.js";

/**
 * The chat's idle sweep, `helpdesk.chat-idle`, every minute (#183 D6,
 * `livechat-technical.md` §4.5 and §7). Three passes, each idempotent, each
 * row decided again under its conversation's lock:
 *
 * 1. **The warning.** An ACTIVE session quiet for the organisation's idle
 *    limit less its warning lead gets one PUBLIC SYSTEM event,
 *    `{ type: "chat_idle_warning", endsAt }`, and `idleWarnedAt`. "Quiet" is
 *    neither side writing (the repository's {@link findQuietSessions}); a
 *    warning counts for the quiet spell it was sent in, so a message after it
 *    arms the next one without a write of its own.
 * 2. **The end.** Quiet for the whole idle limit: ended `idle`
 *    (`end.service.ts`). A visitor's message that commits before the sweep
 *    takes the lock is read under it, and the chat goes on.
 * 3. **The close.** A conversation with no ticket whose last chat ended more
 *    than `helpdesk_chat_reopen_minutes` ago closes (C4's `closeConversation`):
 *    out of the open desk, onto the retention clock, and a visitor's next
 *    message starts a new conversation.
 *
 * Each row is its own transaction, so one row's failure is logged and the
 * rest go on; the next minute takes it again.
 */

/** The most rows one pass takes; the rest wait a minute. */
export const IDLE_PASS_LIMIT = 500;

/** What one sweep did. */
export interface IdleSweepResult {
  warned: number;
  ended: number;
  closed: number;
}

/** Seams for the race tests: each called once a pass has read its rows, before it locks any. */
export interface IdleSweepHooks {
  /** The warn-and-end pass's. */
  afterRead?: () => Promise<void>;
  /** The close pass's own: called once it has read the conversations it may close. */
  afterClosableRead?: () => Promise<void>;
}

/** Every organisation's timings, read once per sweep. */
function timingsCache() {
  const cache = new Map<string, Promise<ChatTimings>>();
  return (organizationId: string) => {
    let hit = cache.get(organizationId);
    if (!hit) {
      hit = chatTimingsOf(organizationId);
      cache.set(organizationId, hit);
    }
    return hit;
  };
}

/** Since when nobody has written in the session, as read under the lock. */
function quietSince(conversation: LockedChatConversation, session: ChatSessionRow): number {
  return Math.max(
    conversation.lastRequesterMessageAt?.getTime() ?? 0,
    conversation.lastAgentMessageAt?.getTime() ?? 0,
    session.acceptedAt?.getTime() ?? 0,
    session.queuedAt.getTime(),
  );
}

/** Whether the session was warned in the quiet spell that began at `since`. */
const warnedFor = (session: { idleWarnedAt: Date | null }, since: number) =>
  session.idleWarnedAt !== null && session.idleWarnedAt.getTime() >= since;

/** Warn one session, if under the lock it is still ACTIVE, quiet long enough, and not warned for this spell. */
async function warn(
  conversationId: string,
  timings: ChatTimings,
  now: Date,
): Promise<HelpdeskMessageRow | null> {
  return inChatTransaction(async (tx) => {
    const conversation = await lockChatConversation(tx, conversationId);
    if (!conversation?.isOpen) return null;
    const session = await lockLiveSession(tx, conversationId);
    if (session?.state !== "ACTIVE") return null;
    const since = quietSince(conversation, session);
    const quiet = now.getTime() - since;
    if (quiet < timings.warnAfterMs || quiet >= timings.idleMs) return null;
    if (warnedFor(session, since)) return null;
    const { message } = await appendMessageInTransaction(tx, {
      conversationId,
      kind: "EVENT",
      visibility: "PUBLIC",
      author: { type: "SYSTEM" },
      event: {
        type: "chat_idle_warning",
        endsAt: new Date(since + timings.idleMs).toISOString(),
      },
      channel: "system",
    });
    await stampIdleWarning(tx, session.id, now);
    return message;
  });
}

/** End one session `idle`, if under the lock it is still quiet for the whole limit. */
async function endIdle(conversationId: string, timings: ChatTimings, now: Date) {
  const end = await inChatTransaction((tx) =>
    endChatInTransaction(tx, conversationId, {
      by: "idle",
      now,
      proceed: (conversation, session) =>
        session.state === "ACTIVE" &&
        now.getTime() - quietSince(conversation, session) >= timings.idleMs,
    }),
  );
  return end ? settleChatEnd(end) : null;
}

/** Close one conversation, if under the lock its chats are still over, past the window, with no ticket. */
async function closeEnded(conversationId: string, timings: ChatTimings, now: Date) {
  return inChatTransaction(async (tx) => {
    const conversation = await lockChatConversation(tx, conversationId);
    if (!conversation?.isOpen || conversation.hasTicket) return false;
    if (await lockLiveSession(tx, conversationId)) return false;
    const endedAt = await lastChatEndedAt(tx, conversation.organizationId, conversationId);
    if (!endedAt || now.getTime() - endedAt.getTime() < timings.reopenMs) return false;
    await closeConversation(tx, conversationId, now);
    return true;
  });
}

/** Run one row, logging instead of throwing: the other rows go on. */
async function guarded<T>(
  log: FastifyBaseLogger,
  what: string,
  conversationId: string,
  work: () => Promise<T>,
): Promise<T | null> {
  try {
    return await work();
  } catch (error) {
    log.error({ err: error, conversationId }, `helpdesk chat idle sweep: ${what} failed`);
    return null;
  }
}

/** One sweep: warn, end, close (above). */
export async function runChatIdleSweep(
  now: Date = new Date(),
  options: { logger?: FastifyBaseLogger; hooks?: IdleSweepHooks } = {},
): Promise<IdleSweepResult> {
  const log = options.logger ?? processLogger;
  const timingsOf = timingsCache();
  const result: IdleSweepResult = { warned: 0, ended: 0, closed: 0 };

  const quiet = await findQuietSessions(
    new Date(now.getTime() - SHORTEST_WARN_AFTER_MS),
    IDLE_PASS_LIMIT,
  );
  await options.hooks?.afterRead?.();
  for (const row of quiet) {
    const timings = await timingsOf(row.organizationId);
    const quietFor = now.getTime() - row.quietSince.getTime();
    if (quietFor >= timings.idleMs) {
      const end = await guarded(log, "end", row.conversationId, () =>
        endIdle(row.conversationId, timings, now),
      );
      if (end) result.ended += 1;
    } else if (quietFor >= timings.warnAfterMs && !warnedFor(row, row.quietSince.getTime())) {
      const warning = await guarded(log, "warning", row.conversationId, () =>
        warn(row.conversationId, timings, now),
      );
      if (warning) {
        result.warned += 1;
        await publishAndMark(warning);
      }
    }
  }

  const closable = await findEndedChatConversations(now, IDLE_PASS_LIMIT);
  await options.hooks?.afterClosableRead?.();
  for (const row of closable) {
    const timings = await timingsOf(row.organizationId);
    if (now.getTime() - row.lastEndedAt.getTime() < timings.reopenMs) continue;
    const closed = await guarded(log, "close", row.conversationId, () =>
      closeEnded(row.conversationId, timings, now),
    );
    if (closed) {
      result.closed += 1;
      await publishConversationChanged(row.conversationId);
    }
  }
  return result;
}
