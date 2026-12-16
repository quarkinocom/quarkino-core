import { resolveSettingValue } from "../../settings/setting-resolution.js";

/**
 * Quiet hours and the per-recipient frequency cap (M41 T41.5c).
 *
 * A customer with three expiring holds should not get three messages at 03:00,
 * and the two halves of that sentence are two different controls: WHEN a
 * message may arrive, and HOW MANY.
 *
 * Both DEFER rather than drop. A reminder that is worth sending at all is worth
 * sending an hour later, and a cap that discarded messages would trade a
 * nuisance for a customer who never heard about their expiring hold.
 *
 * The exception is a reminder that is worthless late — an expiry warning
 * delivered after the expiry — which the scanner declares and which is DROPPED
 * with a recorded reason. That is the one case where deferring is worse.
 */

export const QUIET_START_KEY = "notifications_quiet_hours_start";
export const QUIET_END_KEY = "notifications_quiet_hours_end";
export const QUIET_TIMEZONE_KEY = "notifications_quiet_hours_timezone";
/** Reminders one recipient may receive per {@link CAP_WINDOW_KEY} hours. */
export const CAP_PER_WINDOW_KEY = "notifications_reminder_cap_per_window";
export const CAP_WINDOW_KEY = "notifications_reminder_cap_window_hours";

export const DEFAULTS = {
  /** Unset by default: quiet hours are a shop's choice, not an assumption. */
  startHour: null as number | null,
  endHour: null as number | null,
  timezone: "UTC",
  capPerWindow: 3,
  capWindowHours: 24,
} as const;

async function hourSetting(key: string): Promise<number | null> {
  const row = await resolveSettingValue(key);
  if (row === null || row === undefined) return null;
  const raw = typeof row === "number" ? row : Number(row);
  return Number.isFinite(raw) && raw >= 0 && raw <= 23 ? Math.floor(raw) : null;
}

async function numberSetting(key: string, fallback: number): Promise<number> {
  const row = await resolveSettingValue(key);
  const raw = typeof row === "number" ? row : Number(row);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : fallback;
}

export interface QuietHours {
  startHour: number | null;
  endHour: number | null;
  timezone: string;
  capPerWindow: number;
  capWindowHours: number;
}

export async function getQuietHours(): Promise<QuietHours> {
  const [startHour, endHour, tz, capPerWindow, capWindowHours] = await Promise.all([
    hourSetting(QUIET_START_KEY),
    hourSetting(QUIET_END_KEY),
    resolveSettingValue(QUIET_TIMEZONE_KEY),
    numberSetting(CAP_PER_WINDOW_KEY, DEFAULTS.capPerWindow),
    numberSetting(CAP_WINDOW_KEY, DEFAULTS.capWindowHours),
  ]);
  return {
    startHour,
    endHour,
    timezone: typeof tz === "string" && tz ? tz : DEFAULTS.timezone,
    capPerWindow,
    capWindowHours,
  };
}

/** The hour of day at `at`, as read in `timezone`. */
export function hourIn(at: Date, timezone: string): number {
  try {
    return Number(
      new Intl.DateTimeFormat("en-GB", {
        timeZone: timezone,
        hour: "2-digit",
        hour12: false,
      }).format(at),
    );
  } catch {
    // An unparseable timezone setting must not stop the send; UTC is the floor.
    return at.getUTCHours();
  }
}

/**
 * Is this moment inside the quiet window?
 *
 * The window WRAPS: `22 → 8` is the normal shape and it crosses midnight, so a
 * naive `start <= h && h < end` would read it as an empty window and quiet
 * hours would silently do nothing.
 */
export function isQuiet(hour: number, startHour: number, endHour: number): boolean {
  if (startHour === endHour) return false; // a zero-length window is no window
  return startHour < endHour
    ? hour >= startHour && hour < endHour
    : hour >= startHour || hour < endHour;
}

/**
 * When this reminder may next be sent, or `at` if it may go now.
 *
 * The deferral lands on the window's END rather than a fixed delay, so a batch
 * that piled up overnight goes out at opening time rather than trickling.
 */
export function deferToWindowEnd(at: Date, quiet: QuietHours): Date {
  if (quiet.startHour === null || quiet.endHour === null) return at;
  const hour = hourIn(at, quiet.timezone);
  if (!isQuiet(hour, quiet.startHour, quiet.endHour)) return at;

  const hoursUntilEnd = (quiet.endHour - hour + 24) % 24;
  const out = new Date(at.getTime() + Math.max(1, hoursUntilEnd) * 3_600_000);
  // Land on the hour so a night's worth of deferrals share one moment rather
  // than spreading across the minute each was scanned in.
  out.setUTCMinutes(0, 0, 0);
  return out;
}
