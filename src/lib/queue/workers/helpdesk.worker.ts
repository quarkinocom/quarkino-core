import { Worker, type Job } from "bullmq";
import { createRedisConnection } from "../connection.js";
import { QueueName } from "../queue-names.js";
import { HELPDESK_NOTIFY_REQUESTER_JOB, HELPDESK_REPUBLISH_JOB } from "../queues.js";
import { logger } from "../../logger.js";
import { runRequesterEmail } from "../../../services/helpdesk/notify/requester-email.js";
import { runHelpdeskRepublish } from "../../../services/helpdesk/realtime/republish.js";

/**
 * The helpdesk's worker (#182 C3, D-011 §10): every helpdesk job, on the one
 * `helpdesk` queue, run by name:
 *
 * - `helpdesk.republish`, every 30 s: the messages whose publish after the
 *   append failed (§5.6);
 * - `helpdesk.notify-requester`, delayed, one per conversation at a time: the
 *   email telling a requester of an agent's answers (#182 C10, §7.3).
 *
 * `concurrency: 1`: a sweep that overlapped itself would publish one row
 * twice. Harmless, since a client de-duplicates by id and `rev`, but noise.
 */
export async function processHelpdeskJob(job: Job): Promise<void> {
  if (job.name === HELPDESK_REPUBLISH_JOB) {
    await runHelpdeskRepublish();
    return;
  }
  if (job.name === HELPDESK_NOTIFY_REQUESTER_JOB) {
    const { conversationId } = job.data as { conversationId?: unknown };
    if (typeof conversationId !== "string") {
      throw new Error("helpdesk.notify-requester: the job names no conversation");
    }
    await runRequesterEmail(conversationId);
    return;
  }
  throw new Error(`helpdesk worker: no handler for job "${job.name}"`);
}

export function startHelpdeskWorker(): Worker {
  const worker = new Worker(QueueName.Helpdesk, processHelpdeskJob, {
    connection: createRedisConnection(),
    concurrency: 1,
  });

  worker.on("failed", (job, err) => {
    logger.error(
      { jobId: job?.id, jobName: job?.name, attemptsMade: job?.attemptsMade, error: err.message },
      "helpdesk job failed",
    );
  });

  return worker;
}
