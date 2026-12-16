import { Queue } from "bullmq";
import { createRedisConnection } from "../../lib/queue/connection.js";

/**
 * The module's queue, as a process that enqueues holds it (M81 T81.16).
 *
 * A job is "this chat has something waiting", not an update: the updates are
 * rows, and the job's handler takes the chat's turn and works through them in
 * order. So a job that is run twice, or late, or after another did its work,
 * finds what is waiting and does that.
 */

/** The queue's name is a Redis key and has one owner: never rename it. */
export const CHAT_BOT_UPDATES_QUEUE = "chat-bot-updates";
export const CHAT_TURN_JOB = "chat-turn";

export interface ChatTurnJobData {
  channelId: string;
  chatId: string;
  /** How many times this job found the chat's turn taken and stepped back. */
  waits?: number;
}

let queue: Queue<ChatTurnJobData> | null = null;

/** One handle per process, made when first needed: a process that enqueues nothing opens nothing. */
function updatesQueue(): Queue<ChatTurnJobData> {
  queue ??= new Queue<ChatTurnJobData>(CHAT_BOT_UPDATES_QUEUE, {
    connection: createRedisConnection(),
  });
  return queue;
}

/** Ask for the chat's turn, `delayMs` from now. */
export async function enqueueChatTurn(data: ChatTurnJobData, delayMs = 0): Promise<void> {
  await updatesQueue().add(CHAT_TURN_JOB, data, {
    ...(delayMs > 0 ? { delay: delayMs } : {}),
    // The rows are the record. A job that failed left its updates waiting, and
    // the retry finds them; one that is spent leaves them for the next update.
    attempts: 5,
    backoff: { type: "exponential", delay: 1_000 },
    removeOnComplete: true,
    removeOnFail: 100,
  });
}

/** How many turns are asked for and not yet taken: waiting, delayed, or running. */
export async function countChatTurnJobs(): Promise<{ pending: number; delayed: number }> {
  const counts = await updatesQueue().getJobCounts("waiting", "delayed", "active");
  const delayed = counts.delayed ?? 0;
  return { pending: (counts.waiting ?? 0) + (counts.active ?? 0) + delayed, delayed };
}

/** For a test, and for a process that is shutting down. */
export async function closeChatBotQueue(): Promise<void> {
  const open = queue;
  queue = null;
  await open?.close();
}

/** Test seam: forget every job that is waiting. */
export async function drainChatBotQueue(): Promise<void> {
  await updatesQueue().obliterate({ force: true });
}
