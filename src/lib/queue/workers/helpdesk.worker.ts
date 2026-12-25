import { Worker, type Job } from "bullmq";
import { createRedisConnection } from "../connection.js";
import { QueueName } from "../queue-names.js";
import {
  HELPDESK_AUTO_CLOSE_JOB,
  HELPDESK_CHAT_OFFLINE_JOB,
  HELPDESK_CHAT_IDLE_JOB,
  HELPDESK_NOTIFY_CHAT_JOB,
  HELPDESK_NOTIFY_REQUESTER_JOB,
  HELPDESK_PENDING_AUTO_SOLVE_JOB,
  HELPDESK_NOTIFY_TEAM_JOB,
  HELPDESK_REPUBLISH_JOB,
  HELPDESK_RETENTION_JOB,
} from "../queues.js";
import { logger } from "../../logger.js";
import { runRequesterEmail } from "../../../services/helpdesk/notify/requester-email.js";
import { runTeamNotice } from "../../../services/helpdesk/notify/dispatcher.js";
import { parseChatNoticeJob, runChatNotice } from "../../../services/helpdesk/notify/chat.js";
import { runHelpdeskRepublish } from "../../../services/helpdesk/realtime/republish.js";
import { runHelpdeskRetention } from "../../../services/helpdesk/lifecycle/retention.js";
import {
  runAutoClose,
  runPendingAutoSolve,
} from "../../../services/helpdesk/ticket/auto-status.service.js";
import { runChatIdleSweep } from "../../../services/helpdesk/chat/lifecycle/idle.service.js";
import { runDepartedSweep } from "../../../services/helpdesk/routing/departed.service.js";
import { runRouteJob } from "../../../services/helpdesk/routing/routing.service.js";
import { runChatOfflineSweep } from "../../../services/helpdesk/chat/offline.service.js";
import {
  HELPDESK_ROUTE_JOB,
  HELPDESK_UNASSIGN_DEPARTED_JOB,
  type DepartedTarget,
  type RouteTarget,
} from "../../../services/helpdesk/routing/triggers.js";

/**
 * The helpdesk's worker (#182 C3, D-011 §10): every helpdesk job, on the one
 * `helpdesk` queue, run by name:
 *
 * - `helpdesk.republish`, every 30 s: the messages whose publish after the
 *   append failed (§5.6);
 * - `helpdesk.notify-requester`, delayed, one per conversation at a time: the
 *   email telling a requester of an agent's answers (#182 C10, §7.3);
 * - `helpdesk.notify-team`, at once, one per requester message on a ticket
 *   nobody owns: its team told, once a minute (#182 C10, §7.3);
 * - `helpdesk.notify-chat`, delayed, one per conversation and side at a
 *   time: a chat's notices, decided when they are sent (#183 D8);
 * - `helpdesk.route` (#182 C8), which hands a team's queue out;
 * - `helpdesk.unassign-departed` (#182 C8), which gives back what somebody who
 *   may no longer work it still owns;
 * - `helpdesk.retention`, nightly: the closed purge and the guest backstop
 *   (#182 C12);
 * - `helpdesk.auto-close` and `helpdesk.pending-auto-solve`, hourly: a solved
 *   ticket closed, a quiet pending one solved, after each organisation's
 *   window (#182 C11).
 * - `helpdesk.chat-offline`, every minute: a waiting chat whose team has
 *   nobody left becomes a ticket (#183 D5).
 *   (#182 C12).
 * - `helpdesk.chat-idle`, every minute: a quiet chat's warning and end, and
 *   the close of one past its reopen window (#183 D6).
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
  if (job.name === HELPDESK_NOTIFY_TEAM_JOB) {
    const { conversationId, seq, authorUserId, window } = job.data as Record<string, unknown>;
    if (
      typeof conversationId !== "string" ||
      typeof seq !== "number" ||
      typeof window !== "number" ||
      (authorUserId !== null && typeof authorUserId !== "string")
    ) {
      throw new Error("helpdesk.notify-team: the job names no message");
    }
    await runTeamNotice({ conversationId, seq, authorUserId, window });
    return;
  }
  if (job.name === HELPDESK_NOTIFY_CHAT_JOB) {
    const notice = parseChatNoticeJob(job.data);
    if (!notice) throw new Error("helpdesk.notify-chat: the job names no conversation");
    await runChatNotice(notice);
    return;
  }
  if (job.name === HELPDESK_ROUTE_JOB) {
    await runRouteJob((job.data ?? {}) as RouteTarget);
    return;
  }
  if (job.name === HELPDESK_UNASSIGN_DEPARTED_JOB) {
    await runDepartedSweep((job.data ?? {}) as DepartedTarget);
    return;
  }
  if (job.name === HELPDESK_RETENTION_JOB) {
    await runHelpdeskRetention();
    return;
  }
  if (job.name === HELPDESK_AUTO_CLOSE_JOB) {
    await runAutoClose();
    return;
  }
  if (job.name === HELPDESK_PENDING_AUTO_SOLVE_JOB) {
    await runPendingAutoSolve();
    return;
  }
  if (job.name === HELPDESK_CHAT_OFFLINE_JOB) {
    await runChatOfflineSweep();
    return;
  }
  if (job.name === HELPDESK_CHAT_IDLE_JOB) {
    await runChatIdleSweep();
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
