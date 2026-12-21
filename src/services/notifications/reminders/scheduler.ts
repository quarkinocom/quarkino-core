import { apiBaseUrl } from "../api-base-url.js";
import { createHash } from "node:crypto";
import { logger } from "../../../lib/logger.js";
import { notificationReminderQueue } from "../../../lib/queue/queues.js";
import {
  cancelPendingForSubject,
  claimOccurrence,
  countRecentSendsForSubjects,
  deferOccurrence,
  findOccurrence,
  findReminder,
  listDueOccurrences,
  listEnabledReminders,
  markOccurrenceCancelled,
  markOccurrenceSent,
  markOccurrenceSkipped,
} from "../../../repositories/notifications/reminder.repository.js";
import { notify, type NotifyOptions } from "../notify.js";
import type { RecipientRef } from "./define.js";
import { getScanner, isDefinedScanner, registeredScanners } from "./registry.js";
import { deferToWindowEnd, getQuietHours } from "./quiet-hours.js";

/**
 * Finding what is due, and sending it (M41 T41.5a, T41.5b, T41.5c).
 *
 * Two halves that meet at a row. The SCAN claims occurrences and enqueues one
 * job each; the SEND re-checks that the reason still holds and calls `notify()`
 * unchanged — a reminder is a producer like any other, not a second send path.
 */

/** The payload the reminder worker consumes. Ids and nothing else. */
export interface ReminderJobData {
  occurrenceId: string;
}

/**
 * BullMQ refuses a custom job id containing `:`, and the natural key here is a
 * colon-joined tuple — the same constraint `deliveryJobIdFor` works around, and
 * for the same reason: the id must be derivable from the occurrence so a
 * re-enqueue collapses rather than duplicating.
 *
 * It carries the moment the occurrence is due as well (F-236): the queue
 * remembers a finished job's id for a day and silently drops an `add` under
 * it, so a deferral under the first job's id was never run. A deferral has a
 * new due time and so a new id, and a retry of the same deferral computes the
 * same one.
 */
export function reminderJobIdFor(occurrenceId: string, dueAt: Date): string {
  return createHash("sha256")
    .update(`reminder:${occurrenceId}:${dueAt.toISOString()}`)
    .digest("hex");
}

export interface ScanReport {
  claimed: number;
  enqueued: number;
  /** What the scanners that send by themselves sent, rather than claimed (the hold sweep). */
  swept: number;
  /** Claimed occurrences found with no live job, and given one again (#1336). */
  redriven: number;
}

/**
 * One pass over every enabled reminder.
 *
 * Bounded per reminder AND per offset, because the first run after a deployment
 * sees the whole backlog. A scan that enqueued all of it would be a
 * self-inflicted send storm — which is the failure this whole design is shaped
 * around.
 */
export async function scanDueReminders(now: Date = new Date()): Promise<ScanReport> {
  const report: ScanReport = { claimed: 0, enqueued: 0, swept: 0, redriven: 0 };
  const reminders = await listEnabledReminders();

  for (const reminder of reminders) {
    const scanner = getScanner(reminder.trigger);
    if (!scanner) {
      // A disabled module's reminder is its module's, kept for when it is back
      // (M72 T72.3): skipped without a warning. A trigger nobody defines is a
      // mistake, and still says so.
      if (isDefinedScanner(reminder.trigger)) {
        logger.debug(
          { reminder: reminder.key, trigger: reminder.trigger },
          "reminder of a module this instance does not run — skipped",
        );
      } else {
        logger.warn(
          { reminder: reminder.key, trigger: reminder.trigger },
          "reminder names a trigger with no registered scanner — skipped",
        );
      }
      continue;
    }

    // A scanner that sends by itself (the hold reminder, M39 T39.4d's sweep
    // adopted rather than reimplemented) owns its own due window and its own
    // dedupe key, so the scheduler's job is to run it and to be the switch an
    // operator turns off. Asked of the scanner, not of the trigger's name: the
    // scheduler is the kernel's, and the sweep is commerce's (M76 T76.2).
    if (scanner.sweep) {
      report.swept += await scanner.sweep(now);
      continue;
    }

    for (const offsetMinutes of reminder.offsetsMinutes) {
      const due = await scanner.scan({
        reminderKey: reminder.key,
        now,
        offsetMinutes,
        limit: reminder.batchLimit,
      });
      for (const occurrence of due) {
        // The claim IS the idempotency guarantee: an INSERT against a unique
        // key on (reminder, subject, offset). Checking first and inserting
        // second leaves a window two schedulers both pass through, and two
        // schedulers is the normal case the moment there are two workers.
        const claimed = await claimOccurrence({
          reminderKey: reminder.key,
          subjectType: occurrence.subjectType,
          subjectId: occurrence.subjectId,
          offsetMinutes,
          dueAt: now,
        });
        if (!claimed) continue; // somebody already has it, or a past run did
        report.claimed += 1;

        await notificationReminderQueue.add(
          "remind",
          { occurrenceId: claimed.id } satisfies ReminderJobData,
          { jobId: reminderJobIdFor(claimed.id, claimed.dueAt) },
        );
        report.enqueued += 1;
      }
    }
  }
  report.redriven = await redriveStranded(now);
  return report;
}

/** How long a claimed occurrence may be due before the scan asks whether its job is still there. */
export const REDRIVE_AFTER_MINUTES = 15;
/** How many it looks at per tick: a backlog is worked off over ticks, not in one. */
const REDRIVE_BATCH = 200;

/**
 * Give a job back to each claimed occurrence that has lost its own (#1336).
 *
 * The claim is a row and the job is a queue entry, written one after the
 * other, so one can exist without the other: the queue refused the job, or the
 * job used up its attempts while the delivery queue refused its message. The
 * claim then refuses every later scan, and nothing would ever send it. An
 * occurrence still PENDING a while after it was due is asked about here: a job
 * that is waiting, delayed or running is left alone, one that failed is
 * removed, and a new one is added under the same id.
 */
async function redriveStranded(now: Date): Promise<number> {
  const overdue = await listDueOccurrences(
    new Date(now.getTime() - REDRIVE_AFTER_MINUTES * 60_000),
    REDRIVE_BATCH,
  );
  let redriven = 0;
  for (const occurrence of overdue) {
    const jobId = reminderJobIdFor(occurrence.id, occurrence.dueAt);
    const job = await notificationReminderQueue.getJob(jobId);
    if (job) {
      if (!(await job.isFailed())) continue;
      await job.remove();
    }
    await notificationReminderQueue.add(
      "remind",
      { occurrenceId: occurrence.id } satisfies ReminderJobData,
      { jobId },
    );
    redriven += 1;
  }
  return redriven;
}

/**
 * Send one claimed occurrence, or record why not.
 *
 * Everything that could have changed since the scan is re-checked HERE. That is
 * deliberate and it is what makes cancellation an optimisation rather than the
 * guarantee: a resolving path nobody remembered to wire costs a queue entry,
 * not a wrong message.
 */
export async function fireReminder(occurrenceId: string, now: Date = new Date()): Promise<void> {
  const occurrence = await findOccurrence(occurrenceId);
  if (!occurrence || occurrence.status !== "PENDING") return;

  const reminder = await findReminder(occurrence.reminderKey);
  if (!reminder) {
    await markOccurrenceSkipped(occurrenceId, "the reminder definition is gone");
    return;
  }
  // Switched off between the scan and the send: an already-queued job becomes a
  // no-op rather than the last message of a reminder somebody disabled.
  if (!reminder.isEnabled) {
    await markOccurrenceCancelled(occurrenceId, "the reminder was switched off");
    return;
  }

  const scanner = getScanner(reminder.trigger);
  if (!scanner) {
    await markOccurrenceSkipped(
      occurrenceId,
      isDefinedScanner(reminder.trigger)
        ? "its module is not enabled on this instance"
        : "no registered scanner for this trigger",
    );
    return;
  }

  const still = await scanner.stillDue(occurrence.subjectId, now);
  if (!still.due) {
    await markOccurrenceCancelled(occurrenceId, still.reason ?? "the reason resolved");
    return;
  }

  // Read here, like everything else that may have changed since the scan: the
  // address is the one the record holds now (#1330). Before the deferral
  // below, because the frequency cap counts this person's reminders (F-245).
  const recipient = await scanner.recipient(occurrence.subjectId);
  if (!recipient) {
    await markOccurrenceSkipped(occurrenceId, "there is nobody to write to");
    return;
  }

  // Quiet hours and the frequency cap, both of which DEFER rather than drop.
  const quiet = await getQuietHours();
  const deferredTo = deferToWindowEnd(now, quiet);
  const capped = await overFrequencyCap(recipient, quiet, now);
  if (deferredTo.getTime() !== now.getTime() || capped) {
    const target = capped
      ? new Date(Math.max(deferredTo.getTime(), now.getTime() + quiet.capWindowHours * 3_600_000))
      : deferredTo;

    // …unless the wait would make it useless. A warning that something is
    // about to expire, delivered after it did, is the most confusing message
    // this product could send.
    const useless = await scanner.uselessAfter?.(occurrence.subjectId);
    if (useless && target > useless) {
      await markOccurrenceSkipped(
        occurrenceId,
        capped
          ? "the frequency cap would have delayed it past its usefulness"
          : "quiet hours would have delayed it past its usefulness",
      );
      return;
    }
    await deferOccurrence(occurrenceId, target);
    await notificationReminderQueue.add("remind", { occurrenceId } satisfies ReminderJobData, {
      jobId: reminderJobIdFor(occurrenceId, target),
      delay: Math.max(0, target.getTime() - now.getTime()),
    });
    return;
  }

  const built = await scanner.message(occurrence.subjectId, now);
  if (!built) {
    await markOccurrenceSkipped(occurrenceId, "the scanner produced no message");
    return;
  }
  if ("skip" in built) {
    await markOccurrenceSkipped(occurrenceId, built.skip);
    return;
  }

  const outcome = await notify(reminder.eventKey, built.message.context, {
    ...built.message.options,
    ...addressing(recipient, occurrence),
    // Who may lawfully receive a marketing reminder is decided at the send, in
    // one place (`marketingBasisFor`). What this says is only what the record
    // shows: that we have sold to this person before.
    ...(recipient.hasPurchased ? { existingCustomers: recipient.address } : {}),
    // Where a marketing reminder's unsubscribe link points (#1321): without
    // it, `notify()` sends a consent-gated message to nobody.
    unsubscribeBaseUrl: apiBaseUrl(),
    // Per (reminder, occurrence, offset), so a redelivered job cannot send a
    // second copy even if the row's status write lost a race.
    dedupeKey: `reminder:${occurrence.reminderKey}:${occurrence.subjectId}:${occurrence.offsetMinutes}`,
  });
  // The occurrence says what happened to its message (#1330). A duplicate is a
  // send: the job was redelivered after the delivery was written.
  if (outcome.accepted > 0 || outcome.duplicates > 0) {
    await markOccurrenceSent(occurrenceId);
    return;
  }
  // Nothing was sent and nothing decided against sending: the queue refused
  // the job (#1336). The occurrence stays as it is and this job fails, so its
  // retry asks again.
  if (outcome.notEnqueued > 0) {
    throw new Error(`reminder ${occurrence.reminderKey}: its delivery could not be enqueued`);
  }
  await markOccurrenceSkipped(
    occurrenceId,
    outcome.skipped.length > 0
      ? [...new Set(outcome.skipped)].join("; ")
      : "no route delivered it: the event is switched off, or has no channel",
  );
}

/**
 * How `notify()` is told whom a reminder is for. An account is addressed as a
 * user. An address with no account is an anonymous recipient whose address was
 * read from the occurrence's own record, which is what `notify()` requires of
 * one: only an event declared guest-capable reaches it.
 */
function addressing(
  recipient: RecipientRef,
  occurrence: { subjectType: string; subjectId: string },
): Pick<NotifyOptions, "user" | "anonymous"> {
  if (recipient.userId !== null) return { user: recipient.address };
  return {
    anonymous: {
      address: recipient.address,
      originType: occurrence.subjectType,
      originId: occurrence.subjectId,
      ...(recipient.locale ? { locale: recipient.locale } : {}),
    },
  };
}

/**
 * Has this PERSON already had their allowance of reminders in the window?
 *
 * Counted across subjects (F-245): two unpaid orders of one customer are one
 * person receiving two reminders, and a count per order let each of them
 * through. Each scanner says which of its subjects are the recipient's.
 */
async function overFrequencyCap(
  recipient: RecipientRef,
  quiet: { capPerWindow: number; capWindowHours: number },
  now: Date,
): Promise<boolean> {
  const since = new Date(now.getTime() - quiet.capWindowHours * 3_600_000);
  const subjects: { subjectType: string; subjectIds: string[] }[] = [];
  for (const scanner of registeredScanners()) {
    if (!scanner.subjectsOf) continue;
    subjects.push({
      subjectType: scanner.subjectType,
      subjectIds: await scanner.subjectsOf(recipient),
    });
  }
  const sent = await countRecentSendsForSubjects(subjects, since);
  return sent >= quiet.capPerWindow;
}

/**
 * The reason disappeared — cancel whatever is pending for this subject.
 *
 * Called from the paths that resolve a condition: an order paid, a hold
 * converted or released, a cart checked out or emptied. It is an OPTIMISATION,
 * not the guarantee — `fireReminder`'s re-check is the guarantee — so a path
 * that forgets to call it costs a queue entry rather than a wrong message.
 *
 * Never throws: cancelling a reminder must not be able to fail the payment that
 * caused it.
 */
export async function cancelRemindersFor(
  subjectType: string,
  subjectId: string,
  reason: string,
): Promise<void> {
  try {
    await cancelPendingForSubject(subjectType, subjectId, reason);
  } catch (err) {
    logger.error({ err, subjectType, subjectId }, "cancelling pending reminders failed");
  }
}
