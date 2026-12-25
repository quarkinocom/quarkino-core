import { organizationById, resolveSettingValue } from "../../../settings/setting-resolution.js";

/**
 * How long a chat may be quiet, and how long after its end a visitor's
 * message still reopens it (#183 D6, `livechat-product.md` §5.4): three
 * settings, each the organisation's own answer, as each organisation runs its
 * own helpdesk.
 *
 * - `helpdesk_chat_idle_minutes` (30): no message from either side for this
 *   long ends an ACTIVE chat (`idle`).
 * - `helpdesk_chat_idle_warning_minutes` (5): how long before that end the
 *   visitor is warned. Held below the idle limit, so a warning always comes first.
 * - `helpdesk_chat_reopen_minutes` (60): a visitor's message within this long
 *   after the end opens a new session on the same conversation; after it the
 *   conversation closes and a message starts a new one.
 */

export const IDLE_MINUTES_SETTING = "helpdesk_chat_idle_minutes";
export const IDLE_WARNING_MINUTES_SETTING = "helpdesk_chat_idle_warning_minutes";
export const REOPEN_MINUTES_SETTING = "helpdesk_chat_reopen_minutes";

/** The bounds the specs declare, held again here: a stored value outside them is not trusted. */
export const IDLE_MINUTES = { default: 30, min: 2, max: 1440 } as const;
export const IDLE_WARNING_MINUTES = { default: 5, min: 1, max: 60 } as const;
export const REOPEN_MINUTES = { default: 60, min: 0, max: 1440 } as const;

const MINUTE_MS = 60_000;

/** One organisation's chat timings, in milliseconds. */
export interface ChatTimings {
  idleMs: number;
  /** How long quiet before the warning: the idle limit less the warning's lead, at least a minute. */
  warnAfterMs: number;
  reopenMs: number;
}

function minutes(raw: unknown, bounds: { default: number; min: number; max: number }): number {
  const n = typeof raw === "number" && Number.isFinite(raw) ? Math.floor(raw) : NaN;
  if (Number.isNaN(n)) return bounds.default;
  return Math.min(bounds.max, Math.max(bounds.min, n));
}

/** The organisation's chat timings, each held to its bounds. */
export async function chatTimingsOf(organizationId: string): Promise<ChatTimings> {
  const org = organizationById(organizationId);
  const [idle, warning, reopen] = await Promise.all([
    resolveSettingValue(IDLE_MINUTES_SETTING, org),
    resolveSettingValue(IDLE_WARNING_MINUTES_SETTING, org),
    resolveSettingValue(REOPEN_MINUTES_SETTING, org),
  ]);
  const idleMinutes = minutes(idle, IDLE_MINUTES);
  const lead = Math.min(minutes(warning, IDLE_WARNING_MINUTES), idleMinutes - 1);
  return {
    idleMs: idleMinutes * MINUTE_MS,
    warnAfterMs: (idleMinutes - lead) * MINUTE_MS,
    reopenMs: minutes(reopen, REOPEN_MINUTES) * MINUTE_MS,
  };
}

/** The shortest quiet any organisation can be warned after: what the sweep reads from. */
export const SHORTEST_WARN_AFTER_MS = MINUTE_MS;
