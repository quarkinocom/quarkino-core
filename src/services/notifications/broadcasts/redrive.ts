import { logger } from "../../../lib/logger.js";
import { broadcastFanOutQueue } from "../../../lib/queue/queues.js";
import { listQueuedBroadcastsBefore } from "../../../repositories/notifications/broadcast.repository.js";
import { enqueueFanOut, fanOutJobId } from "./broadcast.service.js";

/** How long a broadcast may be QUEUED before the sweep asks whether its job is there. */
export const REDRIVE_BROADCASTS_AFTER_MS = 2 * 60_000;
/** How many it looks at per tick: a backlog is worked off over ticks. */
const REDRIVE_BATCH = 100;

/** Job states that mean a fan-out will run, or is running. */
const LIVE_STATES = new Set(["waiting", "delayed", "active", "prioritized", "waiting-children"]);

/**
 * Give a job back to each broadcast that was queued and has none (F-238).
 *
 * `sendBroadcast` writes the status and then adds the job, one after the
 * other, so a process that died between them, or a queue that was down when it
 * rolled back and could not, leaves a QUEUED broadcast that nothing will ever
 * run: it reads as sent and waits for ever. A broadcast still QUEUED a while
 * after it was sent is asked about here. A job that is waiting, delayed or
 * running is left alone; one that is finished or failed is removed (BullMQ
 * drops an add under an id it still remembers), and the job is added again
 * under the same id. Adding it twice is one job, and the fan-out resumes and
 * writes each delivery under a unique key: nobody is sent the message twice.
 *
 * Runs on the reminder queue's `scan` tick, in its own `try`.
 */
export async function redriveStrandedBroadcasts(now: Date = new Date()): Promise<number> {
  const stranded = await listQueuedBroadcastsBefore(
    new Date(now.getTime() - REDRIVE_BROADCASTS_AFTER_MS),
    REDRIVE_BATCH,
  );
  let redriven = 0;
  for (const broadcast of stranded) {
    const job = await broadcastFanOutQueue.getJob(fanOutJobId(broadcast.id));
    if (job) {
      if (LIVE_STATES.has(await job.getState())) continue;
      await job.remove();
    }
    await enqueueFanOut(broadcast.id, broadcast.scheduledAt, now);
    logger.warn({ broadcastId: broadcast.id }, "a queued broadcast had no job — queued again");
    redriven += 1;
  }
  return redriven;
}
