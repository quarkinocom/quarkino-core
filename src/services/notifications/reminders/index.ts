/**
 * The reminder registry's entry point (M41 T41.5a).
 *
 * The scanners are listed, never discovered: a filesystem scan would make
 * which reminders exist depend on what happened to be on disk, and the
 * scheduler would then find a trigger with nothing behind it. Since M72 T72.4
 * the list is commerce's contribution, and nothing registers one by being
 * imported.
 */

export {
  cancelRemindersFor,
  fireReminder,
  reminderJobIdFor,
  scanDueReminders,
  type ReminderJobData,
} from "./scheduler.js";
export { type ReminderScanner } from "./define.js";
export { getScanner, registeredScanners } from "./registry.js";
export { getQuietHours, isQuiet, deferToWindowEnd, hourIn } from "./quiet-hours.js";
