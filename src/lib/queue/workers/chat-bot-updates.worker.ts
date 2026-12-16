import { Worker, type Job } from "bullmq";
import { createRedisConnection } from "../connection.js";
import { logger } from "../../logger.js";
import { CHAT_BOT_UPDATES_QUEUE, type ChatTurnJobData } from "../../../services/chat-bots/queue.js";
import { processChatTurnJob } from "../../../services/chat-bots/updates.js";

/**
 * Works a chat's waiting updates (M81 T81.16).
 *
 * A job says "this chat has something waiting". Its run takes the chat's turn
 * and hands the chat's updates to the module's handler in order, one at a
 * time (`services/chat-bots/updates.ts` says what makes that hold). Several
 * jobs run at once, each for another chat: a slow conversation holds up
 * nobody else's.
 *
 * Exported for direct testing (a Job-shaped object is enough).
 */
export async function processChatBotUpdates(job: Pick<Job<ChatTurnJobData>, "data">) {
  await processChatTurnJob(job.data);
}

export function startChatBotUpdatesWorker(): Worker<ChatTurnJobData> {
  const worker = new Worker<ChatTurnJobData>(CHAT_BOT_UPDATES_QUEUE, processChatBotUpdates, {
    connection: createRedisConnection(),
    // Chats in parallel. What keeps ONE chat in order is its turn, not this.
    concurrency: 8,
  });
  worker.on("failed", (job, err) => {
    // The updates are rows and are still waiting: the retry, or the chat's
    // next update, finds them.
    logger.error(
      { jobId: job?.id, attemptsMade: job?.attemptsMade, error: err.message },
      "chat-bot updates: a chat's turn failed",
    );
  });
  return worker;
}
