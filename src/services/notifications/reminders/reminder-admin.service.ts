import { prisma } from "../../../database/prisma.js";
import {
  findReminder,
  listReminders,
  updateReminder,
} from "../../../repositories/notifications/reminder.repository.js";
import { reminderOccurrenceListContract } from "../../../models/notifications/reminder.schemas.js";
import { NotFoundError, ValidationError } from "../../../utils/app-error.js";
import type { ListQueryInput } from "../../../utils/list-query.js";
import { pageMeta } from "../../../utils/pagination.js";
import { listDateContext } from "../../settings/report-settings.js";
import { getScanner } from "./registry.js";

/**
 * The reminders, as an operator reads and sets them (#1333).
 *
 * A reminder's copy and wiring are the code's (its reference data converges
 * them); whether it is on, at which offsets and how many per scan are the
 * operator's, and until this there was no way to set them but the database.
 *
 * Only the reminders whose scanner runs here are listed and may be set: one
 * of a module that is switched off keeps its row and its settings for when the
 * module is back, and is not offered meanwhile (M72 T72.3).
 */

export interface ReminderView {
  key: string;
  label: string;
  description: string | null;
  eventKey: string;
  isEnabled: boolean;
  offsetsMinutes: number[];
  /** False where the scanner keeps its own timing and reads no offset. */
  usesOffsets: boolean;
  batchLimit: number;
  updatedAt: Date;
}

type ReminderRow = NonNullable<Awaited<ReturnType<typeof findReminder>>>;

const toView = (row: ReminderRow): ReminderView => ({
  key: row.key,
  label: row.label,
  description: row.description,
  eventKey: row.eventKey,
  isEnabled: row.isEnabled,
  offsetsMinutes: row.offsetsMinutes,
  usesOffsets: getScanner(row.trigger)?.sweep === undefined,
  batchLimit: row.batchLimit,
  updatedAt: row.updatedAt,
});

const NOT_FOUND = () => new NotFoundError({ messageKey: "notification.reminder_not_found" });

async function loadOr404(key: string): Promise<ReminderRow> {
  const row = await findReminder(key);
  // One answer for a key nobody defined and for one whose module is off.
  if (!row || getScanner(row.trigger) === undefined) throw NOT_FOUND();
  return row;
}

/** Every reminder that can run here, by key. Never paginated: the code declares them. */
export async function listRemindersForAdmin(): Promise<{ reminders: ReminderView[] }> {
  const rows = await listReminders();
  return {
    reminders: rows.filter((row) => getScanner(row.trigger) !== undefined).map(toView),
  };
}

export async function getReminderForAdmin(key: string): Promise<{ reminder: ReminderView }> {
  return { reminder: toView(await loadOr404(key)) };
}

export interface UpdateReminderInput {
  isEnabled?: boolean;
  offsetsMinutes?: number[];
  batchLimit?: number;
}

/** The three settings an operator owns, as an audit row records them. */
export type ReminderSettings = Required<UpdateReminderInput>;

const settingsOf = (row: ReminderRow): ReminderSettings => ({
  isEnabled: row.isEnabled,
  offsetsMinutes: [...row.offsetsMinutes],
  batchLimit: row.batchLimit,
});

/**
 * Set a reminder's switch, offsets or batch size.
 *
 * Offsets are stored ascending and each once: the scan claims one occurrence
 * per (subject, offset), so a repeated offset is one message and reads as two.
 * A reminder that is on must have a time to fire at, unless its scanner keeps
 * its own; that one takes no offsets at all, since nothing would read them.
 */
export async function updateReminderForAdmin(
  key: string,
  input: UpdateReminderInput,
): Promise<{ reminder: ReminderView; before: ReminderSettings; after: ReminderSettings }> {
  const row = await loadOr404(key);
  const usesOffsets = getScanner(row.trigger)?.sweep === undefined;

  const offsets =
    input.offsetsMinutes === undefined
      ? undefined
      : [...new Set(input.offsetsMinutes)].sort((a, b) => a - b);
  if (offsets !== undefined && offsets.length !== input.offsetsMinutes!.length) {
    throw new ValidationError({ offsetsMinutes: "notification.reminder_offsets_repeat" });
  }
  if (!usesOffsets && offsets !== undefined && offsets.length > 0) {
    throw new ValidationError({ offsetsMinutes: "notification.reminder_offsets_not_used" });
  }
  const willBeOn = input.isEnabled ?? row.isEnabled;
  const willHave = offsets ?? row.offsetsMinutes;
  if (usesOffsets && willBeOn && willHave.length === 0) {
    throw new ValidationError({ offsetsMinutes: "notification.reminder_needs_an_offset" });
  }

  const updated = await updateReminder(key, {
    ...(input.isEnabled !== undefined ? { isEnabled: input.isEnabled } : {}),
    ...(offsets !== undefined ? { offsetsMinutes: offsets } : {}),
    ...(input.batchLimit !== undefined ? { batchLimit: input.batchLimit } : {}),
  });
  return { reminder: toView(updated), before: settingsOf(row), after: settingsOf(updated) };
}

/** One reminder's occurrences: what was due, and what became of each. */
export async function listReminderOccurrencesForAdmin(
  key: string,
  query: ListQueryInput & { status?: string },
) {
  await loadOr404(key);
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const {
    where: bounds,
    orderBy,
    page,
  } = reminderOccurrenceListContract.resolve(query, dateContext);
  const where = {
    ...bounds,
    reminderKey: key,
    ...(query.status !== undefined ? { status: query.status } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.notificationReminderOccurrence.findMany({
      where,
      orderBy,
      skip: page.skip,
      take: page.take,
      select: {
        id: true,
        subjectType: true,
        subjectId: true,
        offsetMinutes: true,
        dueAt: true,
        status: true,
        reason: true,
        sentAt: true,
        createdAt: true,
      },
    }),
    prisma.notificationReminderOccurrence.count({ where }),
  ]);
  return { occurrences: rows, ...pageMeta(total, page) };
}
