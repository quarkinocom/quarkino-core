import { Worker, type Job } from "bullmq";
import { createRedisConnection } from "../connection.js";
import { QueueName } from "../queue-names.js";
import { logger } from "../../logger.js";
import { skipWhenFeatureOff } from "../../../services/features/scheduled-runs.js";
// Through the index, so importing the worker REGISTERS the scanners.
import {
  fireReminder,
  scanDueReminders,
  type ReminderJobData,
} from "../../../services/notifications/reminders/index.js";
import {
  fireReportSchedule,
  scanDueReportSchedules,
} from "../../../services/reports/schedule.service.js";
import {
  fireExportSchedule,
  scanDueExportSchedules,
} from "../../../services/export/schedule.service.js";
import { sweepUnresolvedReceipts } from "../../../services/notifications/receipts.service.js";
import { pollPendingReceipts } from "../../../services/notifications/receipt-poll.service.js";
import {
  closeDigestWindow,
  sweepDigestWindows,
} from "../../../services/notifications/digest/close.js";
import { redriveStrandedBroadcasts } from "../../../services/notifications/broadcasts/redrive.js";
import { notificationReminderQueue } from "../queues.js";
import { isKnownJob, jobHandlerFor } from "../job-handlers.js";

/**
 * The time-triggered worker (M41 T41.5a; M43 T43.3c rides it).
 *
 * Job names on one queue: `scan` finds what has come due and claims it,
 * `remind` sends one claimed reminder occurrence, and `report-schedule`
 * delivers one claimed report firing. Splitting them across queues would give
 * an operator several things to watch where one is the truth.
 *
 * ## Why M43's schedules are HERE and not in a scheduler of their own
 *
 * Because M43's breakdown forbids a second scheduler, and this one already
 * answers the question: a repeatable tick, a claim by unique key before
 * anything is enqueued, and one job per claim. Building a parallel version of
 * that for reports would mean two repeatable jobs, two backlog bounds and two
 * places to look when something did not arrive.
 *
 * M51's receipt sweep rides the same `scan` tick for the same reason, and is
 * the third feature to do so rather than the third clock to watch. Its digest
 * windows are the fourth, under the job name `digest-window`.
 *
 * A module's job rides it too, and runs through the handler the module
 * declares beside its schedule (`jobs` in its manifest, M76 T76.2): commerce's
 * price sample, watchlist alerts and claim ageing sweep (D51.6). This worker
 * asks for one by the job's name before its own branches, and imports no
 * module to do so. The claim sweep was the scan's rider, enqueued on every
 * tick whatever the modules, so an instance without commerce ran it (#1314).
 *
 * What a report schedule is NOT is a `NotificationReminder` row. A reminder is
 * a customer message and passes through marketing consent, quiet hours and a
 * frequency cap; none of those should stand between an accountant and the
 * figures they asked for at seven in the morning. So it reuses the MECHANISM
 * and not the data model — see `services/reports/schedule.service.ts`.
 *
 * No half throws into BullMQ on a business outcome. A reminder that is no
 * longer due is not a failure — it is the good outcome — and letting it retry
 * would turn "the customer paid" into a job that fails five times. The same
 * holds for a schedule whose creator lost access: it is disabled and reported,
 * not retried five times against a permission that is gone.
 */
/** The claimed-firing job a report schedule enqueues. */
export interface ReportScheduleJobData {
  reportScheduleRunId: string;
}
/** The claimed firing an EXPORT schedule enqueues (M57 T57.10). */
export interface ExportScheduleJobData {
  exportScheduleRunId: string;
}
/** The window whose time is up (M51 T51.5b). The claim happens in the job. */
export interface DigestWindowJobData {
  digestWindowId: string;
}
export async function processNotificationReminder(
  job: Job<
    Partial<ReminderJobData & ReportScheduleJobData & ExportScheduleJobData & DigestWindowJobData>
  >,
): Promise<void> {
  // A unit's own job on this queue first (M76 T76.2): commerce's price sample,
  // watchlist alerts and claim sweep ride it, declared with their handlers in
  // commerce's manifest. The switch of the feature its schedule serves before any query
  // of its own (M72 T72.9).
  const handler = jobHandlerFor(QueueName.NotificationReminder, job.name);
  if (handler) {
    if (await skipWhenFeatureOff(job)) return;
    await handler.run(job);
    return;
  }

  if (job.name === "scan") {
    const report = await scanDueReminders();
    if (report.claimed > 0 || report.swept > 0) {
      logger.info({ ...report }, "reminder scan");
    }
    // The same tick, deliberately (M43 T43.3c). A schedule sweep that failed
    // must not stop the reminder scan that already succeeded, and vice versa —
    // they are independent features sharing one clock.
    try {
      const schedules = await scanDueReportSchedules(new Date(), enqueueReportSchedule);
      if (schedules.claimed > 0) logger.info({ ...schedules }, "report schedule sweep");
    } catch (err) {
      logger.error({ err }, "report schedule sweep failed");
    }
    // M57 T57.10, the SIXTH feature on this clock and not the second scheduler
    // to watch. Same tick, same claim-by-unique-key, same one-job-per-claim —
    // and wrapped in its own try for the reason every other rider here is: a
    // sweep that failed must not stop the ones that already succeeded.
    try {
      const exports = await scanDueExportSchedules(new Date(), enqueueExportSchedule);
      // The skip is LOGGED rather than silent: a kill switch whose effect is
      // indistinguishable from "nothing was due" is one nobody can tell is on.
      if (exports.claimed > 0 || exports.skipped) {
        logger.info({ ...exports }, "export schedule sweep");
      }
    } catch (err) {
      logger.error({ err }, "export schedule sweep failed");
    }
    // M51 T51.4b, on the same tick and for the same reason: a delivery receipt
    // that arrived before its attempt committed is parked, and this is what
    // places it. No queue and no clock of its own (D51.6) — the third feature
    // to ride this one rather than the third scheduler to watch.
    try {
      const receipts = await sweepUnresolvedReceipts();
      if (receipts.applied > 0 || receipts.expired > 0) {
        logger.info({ ...receipts }, "notification receipt sweep");
      }
    } catch (err) {
      logger.error({ err }, "notification receipt sweep failed");
    }
    // M80 T80.17, on the same clock: a gateway that reports delivery only when
    // asked is asked here. Its own try, like every rider above.
    try {
      const polled = await pollPendingReceipts();
      if (polled.asked > 0 || polled.unknown > 0 || polled.failedChannels > 0) {
        logger.info({ ...polled }, "notification receipt poll");
      }
    } catch (err) {
      logger.error({ err }, "notification receipt poll failed");
    }
    // F-238: a broadcast that was queued and lost its fan-out job gets one.
    try {
      const redriven = await redriveStrandedBroadcasts();
      if (redriven > 0) logger.info({ redriven }, "stranded broadcast sweep");
    } catch (err) {
      logger.error({ err }, "stranded broadcast sweep failed");
    }
    // M51 T51.5b, the fourth feature on this clock. The sweep only ENQUEUES:
    // the claim that decides who sends belongs in the job, so two sweeps that
    // overlap produce one send rather than a race the sweep has to win.
    try {
      const digests = await sweepDigestWindows(new Date(), enqueueDigestWindow);
      if (digests.due > 0) logger.info({ ...digests }, "digest window sweep");
    } catch (err) {
      logger.error({ err }, "digest window sweep failed");
    }
    return;
  }

  if (job.name === "digest-window") {
    const windowId = job.data?.digestWindowId;
    if (!windowId) {
      logger.warn({ jobId: job.id }, "digest window job with no window id — ignored");
      return;
    }
    const report = await closeDigestWindow(windowId);
    if (report.claimed) logger.info({ windowId, ...report }, "digest window closed");
    return;
  }

  if (job.name === "export-schedule") {
    const runId = job.data?.exportScheduleRunId;
    if (!runId) {
      logger.warn({ jobId: job.id }, "export schedule job with no run id — ignored");
      return;
    }
    const result = await fireExportSchedule(runId);
    logger.info({ runId, ...result }, "export schedule fired");
    return;
  }

  if (job.name === "report-schedule") {
    const runId = job.data?.reportScheduleRunId;
    if (!runId) {
      logger.warn({ jobId: job.id }, "report schedule job with no run id — ignored");
      return;
    }
    const result = await fireReportSchedule(runId);
    logger.info({ runId, ...result }, "report schedule fired");
    return;
  }

  if (job.name !== "remind") {
    // A module that is off keeps its job's name known, so its stale job is
    // dropped quietly; a name no unit declares is a mistake, and says so.
    if (isKnownJob(QueueName.NotificationReminder, job.name)) {
      logger.info(
        { jobId: job.id, name: job.name },
        "job of a module this instance does not run — dropped",
      );
    } else {
      logger.warn({ jobId: job.id, name: job.name }, "job no unit handles — dropped");
    }
    return;
  }
  const occurrenceId = job.data?.occurrenceId;
  if (!occurrenceId) {
    logger.warn({ jobId: job.id }, "reminder job with no occurrence id — ignored");
    return;
  }
  await fireReminder(occurrenceId);
}

/**
 * Enqueue one claimed firing.
 *
 * The job id is derived from the RUN, so a re-enqueue of the same firing
 * collapses onto one job — the second half of the idempotency guarantee, whose
 * first half is the unique key the claim inserted against. BullMQ refuses a
 * custom job id containing a colon, which is why this is prefixed rather than
 * joined.
 */
async function enqueueExportSchedule(runId: string): Promise<void> {
  await notificationReminderQueue.add(
    "export-schedule",
    { exportScheduleRunId: runId } satisfies ExportScheduleJobData,
    { jobId: `export-schedule-${runId}` },
  );
}

async function enqueueReportSchedule(runId: string): Promise<void> {
  await notificationReminderQueue.add(
    "report-schedule",
    { reportScheduleRunId: runId } satisfies ReportScheduleJobData,
    { jobId: `report-schedule-${runId}` },
  );
}

export function startNotificationReminderWorker(): Worker<
  Partial<ReminderJobData & ReportScheduleJobData>
> {
  const worker = new Worker<Partial<ReminderJobData & ReportScheduleJobData>>(
    QueueName.NotificationReminder,
    processNotificationReminder,
    // Modest concurrency: the send is `notify()`, which only enqueues, so the
    // work here is database reads rather than anything that waits on a vendor.
    { connection: createRedisConnection(), concurrency: 5 },
  );

  worker.on("failed", (job, err) => {
    logger.error({ jobId: job?.id, error: err.message }, "reminder job failed");
  });

  return worker;
}

/**
 * Enqueue one due window.
 *
 * The job id is derived from the WINDOW, so two sweeps that both see it due
 * collapse onto one job. That is a convenience rather than the guarantee — the
 * guarantee is the conditional UPDATE inside `closeDigestWindow`, which holds
 * even when BullMQ has forgotten the job id.
 */
async function enqueueDigestWindow(windowId: string): Promise<void> {
  await notificationReminderQueue.add(
    "digest-window",
    { digestWindowId: windowId } satisfies DigestWindowJobData,
    { jobId: `digest-window-${windowId}` },
  );
}
