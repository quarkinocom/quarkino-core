import type { FastifyBaseLogger } from "fastify";
import { logger as processLogger } from "../../../../lib/logger.js";
import {
  findClosableChatConversations,
  findDueQuietSessions,
  inChatTransaction,
  lastChatEndedAt,
  lockChatConversation,
  lockLiveSession,
  stampIdleWarning,
  type ChatSessionRow,
  type DueTimes,
  type LockedChatConversation,
  type SweepCursor,
} from "../../../../repositories/helpdesk/chat-lifecycle.repository.js";
import { closeConversation } from "../../../../repositories/helpdesk/ticket.repository.js";
import { appendMessageInTransaction, type HelpdeskMessageRow } from "../../core/message.service.js";
import { publishAndMark } from "../../realtime/republish.js";
import { publishConversationChanged } from "../../realtime/state-events.js";
import { endChatInTransaction, settleChatEnd } from "./end.service.js";
import { everyChatTimings, type ChatTimings, type EveryChatTimings } from "./settings.js";

/**
 * The chat's idle sweep, `helpdesk.chat-idle`, every minute (#183 D6,
 * `livechat-technical.md` §4.5 and §7). Three passes, each idempotent, each
 * row decided again under its conversation's lock:
 *
 * 1. **The warning.** An ACTIVE session quiet for the organisation's idle
 *    limit less its warning lead gets one PUBLIC SYSTEM event,
 *    `{ type: "chat_idle_warning", endsAt }`, and `idleWarnedAt`. "Quiet" is
 *    neither side writing (the repository's {@link findDueQuietSessions}); a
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
 *
 * ## Only what is due is read
 *
 * Each organisation runs on its own timings, so a row's being due is a
 * question for its organisation. The sweep reads every organisation's timings
 * first (two reads, {@link everyChatTimings}), and each pass asks the database
 * only for the rows due by them, a page at a time by a keyset cursor
 * ({@link walkDue}). A seller with a day's reopen window and a thousand chats
 * ended this morning holds up nobody: those rows are not read until they are
 * due. A pass handles at most {@link IDLE_PASS_LIMIT} rows; the rest wait a minute.
 */

/** The most rows one pass handles; the rest wait a minute. */
export const IDLE_PASS_LIMIT = 500;
/**
 * How many due rows one read takes: the pass's whole limit, so a pass reads
 * once, as it did before it paged: the close pass's read walks every open
 * conversation, so each read costs the same whatever its page. The cursor
 * matters where a page is smaller than the limit.
 */
export const IDLE_PAGE_SIZE = IDLE_PASS_LIMIT;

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

/** What a sweep may be told: its log, the race tests' seams, and how much it takes. */
export interface IdleSweepOptions {
  logger?: FastifyBaseLogger;
  hooks?: IdleSweepHooks;
  /** The most rows a pass handles ({@link IDLE_PASS_LIMIT}). */
  limit?: number;
  /** How many due rows a read takes ({@link IDLE_PAGE_SIZE}). */
  pageSize?: number;
}

/**
 * Hand each due row to `handle`, page after page by a keyset cursor, until
 * `limit` rows were handled or a page comes back short.
 *
 * Why not one read of the oldest rows and a filter in code: a global limit
 * followed by a code filter lets one organisation's backlog starve the others.
 * So `read` asks only for due rows, and the cursor moves past every row it
 * handed out, settled or not: a row whose transaction failed is read again at
 * the next run, and never holds the front of a page within this one.
 * Bounded: at most `limit` rows handled, in at most `ceil(limit / pageSize)` reads.
 */
async function walkDue<T>(
  read: (take: number, after: SweepCursor | undefined) => Promise<T[]>,
  cursorOf: (row: T) => SweepCursor,
  bounds: { limit: number; pageSize: number },
  afterFirstRead: (() => Promise<void>) | undefined,
  handle: (row: T) => Promise<void>,
): Promise<void> {
  let after: SweepCursor | undefined;
  let handled = 0;
  let first = true;
  while (handled < bounds.limit) {
    const take = Math.min(bounds.pageSize, bounds.limit - handled);
    const page = await read(take, after);
    if (first) {
      first = false;
      await afterFirstRead?.();
    }
    for (const row of page) {
      await handle(row);
      handled += 1;
    }
    if (page.length < take) return;
    after = cursorOf(page[page.length - 1]!);
  }
}

/** A due time per organisation, from each one's timings. */
function dueTimes<T>(timings: EveryChatTimings, pick: (t: ChatTimings) => T): DueTimes<T> {
  return {
    instance: pick(timings.instance),
    organizations: new Map([...timings.organizations].map(([id, t]) => [id, pick(t)] as const)),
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
  options: IdleSweepOptions = {},
): Promise<IdleSweepResult> {
  const log = options.logger ?? processLogger;
  const timings = await everyChatTimings();
  const bounds = {
    limit: options.limit ?? IDLE_PASS_LIMIT,
    pageSize: options.pageSize ?? IDLE_PAGE_SIZE,
  };
  const before = (ms: number) => new Date(now.getTime() - ms);
  const result: IdleSweepResult = { warned: 0, ended: 0, closed: 0 };

  const quietDue = dueTimes(timings, (t) => ({
    endBy: before(t.idleMs),
    warnBy: before(t.warnAfterMs),
  }));
  await walkDue(
    (take, after) => findDueQuietSessions(quietDue, take, after),
    (row) => ({ at: row.quietSince, id: row.sessionId }),
    bounds,
    options.hooks?.afterRead,
    async (row) => {
      const own = timings.of(row.organizationId);
      const quietFor = now.getTime() - row.quietSince.getTime();
      if (quietFor >= own.idleMs) {
        const end = await guarded(log, "end", row.conversationId, () =>
          endIdle(row.conversationId, own, now),
        );
        if (end) result.ended += 1;
      } else if (quietFor >= own.warnAfterMs && !warnedFor(row, row.quietSince.getTime())) {
        const warning = await guarded(log, "warning", row.conversationId, () =>
          warn(row.conversationId, own, now),
        );
        if (warning) {
          result.warned += 1;
          await publishAndMark(warning);
        }
      }
    },
  );

  const closeBy = dueTimes(timings, (t) => before(t.reopenMs));
  await walkDue(
    (take, after) => findClosableChatConversations(closeBy, take, after),
    (row) => ({ at: row.lastEndedAt, id: row.conversationId }),
    bounds,
    options.hooks?.afterClosableRead,
    async (row) => {
      const closed = await guarded(log, "close", row.conversationId, () =>
        closeEnded(row.conversationId, timings.of(row.organizationId), now),
      );
      if (closed) {
        result.closed += 1;
        await publishConversationChanged(row.conversationId);
      }
    },
  );
  return result;
}
