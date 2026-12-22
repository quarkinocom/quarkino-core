import type { Prisma } from "../../generated/prisma/client.js";
import { logger } from "../../lib/logger.js";
import { composedMap } from "../../modules/composed.js";
import { identityApi } from "../../modules/kernel/public/identities.js";
import { limitsApi } from "../../modules/kernel/public/limits.js";
import {
  closeUpdate,
  findBotChannel,
  findUpdate,
  insertUpdate,
  nextPendingUpdate,
  noteUpdate,
  postponeUpdate,
} from "../../repositories/chat-bots/chat-bot-update.repository.js";
import { chatBotApi } from "./api.js";
import { ChatBotApiError, dialectOf } from "./client.js";
import {
  assertChatUpdateHandler,
  assertOneHandlerPerProvider,
  type ChatUpdate,
  type ChatUpdateHandler,
} from "./define.js";
import { answerPreCheckout, noticeDetail, settlePaidNotice } from "./invoice.js";
import { CHAT_BOT_API_TYPE } from "./provider.js";
import { enqueueChatTurn, type ChatTurnJobData } from "./queue.js";
import { readUpdate, type ReadUpdate } from "./read-update.js";

/**
 * Receiving a messenger's updates (M81 T81.16, D81.8): once, and in a chat's
 * own order.
 *
 * **Once.** An update is a row, unique by its channel and the messenger's id
 * for it. A second delivery is the insert the index refuses: no lock, no
 * look-then-write.
 *
 * **In order, one at a time.** A chat's rows are worked through by rising id,
 * by whoever holds the chat's turn (a lock of the kernel's, per chat). Two
 * chats have two turns and are worked at once. The queue carries "this chat
 * has something waiting" and nothing else, so a job run twice or late does
 * what is waiting and no more.
 *
 * **At least once.** A handler that threw is run again for the same update,
 * after a wait that grows, and while it waits the chat's later updates wait
 * behind it: a conversation is not continued past a message nobody read.
 * After the last try the update is kept as failed for an operator, and the
 * chat goes on.
 */

/** The module's clocks. An object, so a test shortens one without a seam each. */
export const chatBotTiming = {
  /**
   * How long a chat's turn waits after an update arrives. Deliveries a moment
   * apart may land out of order (a messenger posts over several connections);
   * the wait lets them all be rows before the lowest id is taken.
   */
  orderWindowMs: 75,
  /** How many times an update's handler is run before the update is kept as failed. */
  maxAttempts: 5,
  /** The wait before try `attempt + 1`: 2 s, 4 s, 8 s, 16 s. */
  backoffMs: (attempt: number): number => Math.min(1_000 * 2 ** attempt, 60_000),
  /** The longest a handler may take. Past it the try has failed. */
  handlerTimeoutMs: 30_000,
  /** How long a chat's turn is held without being renewed. Longer than a handler may take. */
  turnMs: 60_000,
};

function buildHandlers(
  handlers: readonly ChatUpdateHandler[],
): ReadonlyMap<string, ChatUpdateHandler> {
  handlers.forEach(assertChatUpdateHandler);
  assertOneHandlerPerProvider(handlers);
  return new Map(handlers.map((handler) => [handler.identityProvider, handler] as const));
}

/** The composed handlers, by the identity provider each serves. */
const HANDLERS = composedMap<ChatUpdateHandler>("chatUpdateHandlers", buildHandlers);

export const chatUpdateHandlerFor = (identityProvider: string): ChatUpdateHandler | undefined =>
  HANDLERS.get(identityProvider);

export type Received = "queued" | "duplicate" | "answered" | "not_an_update";

/**
 * Take one update the webhook has authenticated. The row is written before
 * anything else, so whatever happens next, a second delivery is known for one.
 */
export async function receiveUpdate(
  channel: { id: string; config: unknown },
  raw: unknown,
): Promise<Received> {
  const update = readUpdate(raw);
  if (!update) return "not_an_update";
  const row = {
    channelId: channel.id,
    updateId: update.updateId,
    chatId: update.chatId,
    kind: update.kind,
    payload: raw as Prisma.InputJsonValue,
  };

  if (update.kind === "pre_checkout" && update.preCheckout) {
    // 🔒 Answered here, in the request: the messenger cancels a payment whose
    // question waits ten seconds, and a chat's turn may be held for longer
    // than that by the update before it.
    const recorded = await insertUpdate({ ...row, status: "HANDLED" });
    if (!recorded) return "duplicate";
    try {
      const { ok } = await answerPreCheckout(channel.config, update.preCheckout);
      await noteUpdate(recorded.id, ok ? "answered: may be paid" : "answered: may not be paid");
    } catch (err) {
      // Unanswered, the messenger cancels the payment: nothing is charged.
      await noteUpdate(recorded.id, `the answer was not delivered: ${describe(err)}`);
      logger.warn(
        { channelId: channel.id, err: describe(err) },
        "chat-bots: pre-checkout unanswered",
      );
    }
    return "answered";
  }

  const recorded = await insertUpdate(row);
  if (!recorded) {
    // Delivered again. If the first is still waiting, ask for the turn again:
    // its job may be the thing that was lost.
    const first = await findUpdate(channel.id, update.updateId);
    if (first?.status === "PENDING") {
      await enqueueChatTurn({ channelId: channel.id, chatId: update.chatId });
    }
    return "duplicate";
  }
  await enqueueChatTurn(
    { channelId: channel.id, chatId: update.chatId },
    chatBotTiming.orderWindowMs,
  );
  return "queued";
}

/** An error in words that are safe to keep: its class and its own message, cut short. */
export function describe(err: unknown): string {
  if (err instanceof Error) return `${err.name}: ${err.message}`.slice(0, 300);
  return "an error that was not an Error";
}

class HandlerTimeoutError extends Error {
  constructor(ms: number) {
    super(`the handler did not return within ${ms} ms`);
    this.name = "HandlerTimeoutError";
  }
}

function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new HandlerTimeoutError(ms)), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

function asChatUpdate(channelId: string, update: ReadUpdate, raw: unknown): ChatUpdate | null {
  if (!update.from || update.kind === "pre_checkout") return null;
  return Object.freeze({
    channelId,
    updateId: update.updateId.toString(),
    from: update.from,
    chat: { id: update.chatId, private: update.privateChat },
    kind: update.kind,
    raw,
  });
}

interface Handled {
  status: "HANDLED" | "KEPT" | "UNHANDLED";
  reason: string | null;
  detail?: Prisma.InputJsonValue;
  userId: string | null;
}

/** Do everything one update asks for. Throws where it should be tried again. */
async function handleUpdate(
  row: { channelId: string; payload: unknown },
  stored: unknown,
): Promise<Handled> {
  const update = readUpdate(row.payload);
  if (!update) return { status: "KEPT", reason: "the stored update cannot be read", userId: null };
  const provider = dialectOf(stored).identityProvider;

  // The money first, and by the module itself: whether a payment is settled
  // does not hang on a project's handler being there, or being right.
  if (update.kind === "payment" && update.paid) {
    const outcome = await settlePaidNotice(stored, update.paid);
    if (!outcome.settled) {
      logger.error(
        { channelId: row.channelId, updateId: update.updateId.toString(), reason: outcome.reason },
        "chat-bots: a payment notice settled nothing and is kept for an operator",
      );
      return {
        status: "KEPT",
        reason: outcome.reason,
        detail: noticeDetail(update.paid),
        userId: await accountOf(provider, update),
      };
    }
  }

  const given = asChatUpdate(row.channelId, update, row.payload);
  const handler = chatUpdateHandlerFor(provider);
  if (given && handler) {
    await within(handler.handle(given, chatBotApi(row.channelId)), chatBotTiming.handlerTimeoutMs);
  }
  if (update.from) {
    // Somebody who writes to the bot can be written to: the block, if there
    // was one, is over. Bale announces neither, so this is where it is learnt.
    await identityApi
      .setReachable({ provider, subject: update.from.subject }, true)
      .catch(() => undefined);
  }
  return {
    // F-546: an update nobody was composed to take is "received by nobody",
    // which is neither a success nor a failure, and an operator can filter it.
    status: given && !handler ? "UNHANDLED" : "HANDLED",
    reason: given
      ? handler
        ? null
        : "no handler is composed for this messenger"
      : "names no sender",
    userId: await accountOf(provider, update),
  };
}

/** The account the sender's identity names now, for the row's link to a person. */
async function accountOf(provider: string, update: ReadUpdate): Promise<string | null> {
  if (!update.from) return null;
  try {
    return (await identityApi.find({ provider, subject: update.from.subject }))?.userId ?? null;
  } catch {
    return null;
  }
}

export type TurnOutcome =
  /** Somebody else holds the chat's turn. */
  | "busy"
  /** Nothing is waiting, or what is waiting has been handled. */
  | "done"
  /** The next update is not due yet: its handler threw, and it waits. */
  | "waiting";

/**
 * Take the chat's turn and work through what is waiting, lowest id first.
 * Answers what a caller should do next; never throws for a handler's failure.
 */
export async function runChatTurn(
  data: Pick<ChatTurnJobData, "channelId" | "chatId">,
): Promise<{ outcome: TurnOutcome; retryInMs?: number }> {
  const turn = await limitsApi.acquire(`chat_bots:chat:${data.channelId}:${data.chatId}`, {
    ttlMs: chatBotTiming.turnMs,
  });
  if (!turn) return { outcome: "busy" };
  try {
    for (;;) {
      const row = await nextPendingUpdate(data.channelId, data.chatId);
      if (!row) return { outcome: "done" };
      const dueIn = row.nextAttemptAt.getTime() - Date.now();
      // Not due: the chat waits with it. Its later updates are not taken past it.
      if (dueIn > 0) return { outcome: "waiting", retryInMs: dueIn };
      // The turn is renewed for each update; one that is no longer ours stops
      // here, before a second holder and this one both run a handler.
      if (!(await turn.extend(chatBotTiming.turnMs))) return { outcome: "busy" };

      const channel = await findBotChannel(row.channelId);
      const attempts = row.attempts + 1;
      if (!channel || channel.type !== CHAT_BOT_API_TYPE) {
        await closeUpdate(row.id, {
          status: "KEPT",
          attempts,
          reason: "the channel it was posted to is no longer a bot's",
        });
        continue;
      }
      try {
        const handled = await handleUpdate(row, channel.config);
        await closeUpdate(row.id, {
          status: handled.status,
          attempts,
          userId: handled.userId,
          reason: handled.reason,
          ...(handled.detail !== undefined ? { detail: handled.detail } : {}),
        });
      } catch (err) {
        const reason = describe(err);
        if (attempts >= chatBotTiming.maxAttempts) {
          await closeUpdate(row.id, { status: "FAILED", attempts, reason });
          logger.error(
            { channelId: row.channelId, updateId: row.updateId.toString(), attempts, reason },
            "chat-bots: an update's handler failed on every try; kept for an operator",
          );
          continue;
        }
        // A messenger that said how long to wait is obeyed; otherwise the wait grows.
        const wait =
          err instanceof ChatBotApiError && err.retryAfterMs !== undefined
            ? err.retryAfterMs
            : chatBotTiming.backoffMs(attempts);
        await postponeUpdate(row.id, attempts, new Date(Date.now() + wait), reason);
        return { outcome: "waiting", retryInMs: wait };
      }
    }
  } finally {
    await turn.release();
  }
}

/** What the worker does with one job: take the turn, and come back where there is more to do. */
export async function processChatTurnJob(data: ChatTurnJobData): Promise<TurnOutcome> {
  const { outcome, retryInMs } = await runChatTurn(data);
  if (outcome === "busy") {
    // The holder may already have looked for the last time, so this job's
    // update is not assumed seen: it asks again, a little later each time.
    const waits = (data.waits ?? 0) + 1;
    await enqueueChatTurn(
      { channelId: data.channelId, chatId: data.chatId, waits },
      Math.min(100 * 2 ** Math.min(waits, 6), 5_000),
    );
  } else if (outcome === "waiting") {
    await enqueueChatTurn({ channelId: data.channelId, chatId: data.chatId }, (retryInMs ?? 0) + 5);
  }
  return outcome;
}
