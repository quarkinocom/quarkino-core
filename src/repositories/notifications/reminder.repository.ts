import { prisma } from "../../database/prisma.js";
import { isUniqueViolation } from "../../database/unique-violation.js";

/**
 * Persistence for the reminder scheduler (M41 T41.5a/T41.5b).
 *
 * The one function that matters is {@link claimOccurrence}. Everything about
 * this feature's safety rests on the claim being an INSERT against a unique key
 * on `(reminder, subject, offset)` — so a second scan over the same backlog
 * inserts nothing and enqueues nothing, and a deployment cannot re-send a year
 * of history. Keying idempotency on the run instead is the failure that hurts.
 */

export function listEnabledReminders() {
  return prisma.notificationReminder.findMany({ where: { isEnabled: true } });
}

export function listReminders() {
  return prisma.notificationReminder.findMany({ orderBy: { key: "asc" } });
}

export function findReminder(key: string) {
  return prisma.notificationReminder.findUnique({ where: { key } });
}

export function upsertReminder(data: {
  key: string;
  label: string;
  description?: string | null;
  trigger: string;
  eventKey: string;
  offsetsMinutes: number[];
  isEnabled?: boolean;
  batchLimit?: number;
}) {
  return prisma.notificationReminder.upsert({
    where: { key: data.key },
    create: data,
    // `isEnabled` and the offsets are an OPERATOR's settings: a re-seed refreshes
    // the copy and the wiring, never the choices somebody made in the panel.
    update: {
      label: data.label,
      description: data.description ?? null,
      trigger: data.trigger,
      eventKey: data.eventKey,
    },
  });
}

export function updateReminder(
  key: string,
  data: { isEnabled?: boolean; offsetsMinutes?: number[]; batchLimit?: number },
) {
  return prisma.notificationReminder.update({ where: { key }, data });
}

/**
 * Claim one (reminder, subject, offset), or return null because somebody
 * already has.
 *
 * The unique constraint IS the claim. Checking first and inserting second would
 * leave a window two schedulers can both pass through, and two schedulers is
 * the normal case the moment there are two workers.
 */
export async function claimOccurrence(input: {
  reminderKey: string;
  subjectType: string;
  subjectId: string;
  offsetMinutes: number;
  dueAt: Date;
}) {
  try {
    return await prisma.notificationReminderOccurrence.create({ data: input });
  } catch (err) {
    if (isUniqueViolation(err)) {
      return null;
    }
    throw err;
  }
}

export function findOccurrence(id: string) {
  return prisma.notificationReminderOccurrence.findUnique({ where: { id } });
}

export function listDueOccurrences(now: Date, take: number) {
  return prisma.notificationReminderOccurrence.findMany({
    where: { status: "PENDING", dueAt: { lte: now } },
    orderBy: { dueAt: "asc" },
    take,
  });
}

export function markOccurrenceSent(id: string) {
  return prisma.notificationReminderOccurrence.updateMany({
    where: { id, status: "PENDING" },
    data: { status: "SENT", sentAt: new Date() },
  });
}

/**
 * Record a cancellation rather than deleting the row.
 *
 * "Why did this customer not get the reminder" is a question somebody asks a
 * week later, and a deleted row answers it with silence.
 */
export function markOccurrenceCancelled(id: string, reason: string) {
  return prisma.notificationReminderOccurrence.updateMany({
    where: { id, status: "PENDING" },
    data: { status: "CANCELLED", reason: reason.slice(0, 500) },
  });
}

export function markOccurrenceSkipped(id: string, reason: string) {
  return prisma.notificationReminderOccurrence.updateMany({
    where: { id, status: "PENDING" },
    data: { status: "SKIPPED", reason: reason.slice(0, 500) },
  });
}

/** Defer one occurrence — quiet hours and frequency caps both land here. */
export function deferOccurrence(id: string, dueAt: Date) {
  return prisma.notificationReminderOccurrence.updateMany({
    where: { id, status: "PENDING" },
    data: { dueAt },
  });
}

/**
 * Cancel every pending occurrence for a subject — the reason resolved.
 *
 * `reminderKeys` narrows it where a subject has more than one reminder against
 * it; omitted, it cancels them all, which is what "this order is paid" means.
 */
export function cancelPendingForSubject(
  subjectType: string,
  subjectId: string,
  reason: string,
  reminderKeys?: string[],
) {
  return prisma.notificationReminderOccurrence.updateMany({
    where: {
      subjectType,
      subjectId,
      status: "PENDING",
      ...(reminderKeys && reminderKeys.length > 0 ? { reminderKey: { in: reminderKeys } } : {}),
    },
    data: { status: "CANCELLED", reason: reason.slice(0, 500) },
  });
}

export function listOccurrencesForSubject(subjectType: string, subjectId: string) {
  return prisma.notificationReminderOccurrence.findMany({
    where: { subjectType, subjectId },
    orderBy: { dueAt: "asc" },
  });
}

/**
 * How many reminders a person has already been sent in a window (T41.5c,
 * F-245): the SENT occurrences of the subjects that are theirs, per type.
 */
export function countRecentSendsForSubjects(
  subjects: { subjectType: string; subjectIds: string[] }[],
  since: Date,
): Promise<number> {
  const of = subjects.filter((group) => group.subjectIds.length > 0);
  if (of.length === 0) return Promise.resolve(0);
  return prisma.notificationReminderOccurrence.count({
    where: {
      status: "SENT",
      sentAt: { gte: since },
      OR: of.map((group) => ({
        subjectType: group.subjectType,
        subjectId: { in: group.subjectIds },
      })),
    },
  });
}
