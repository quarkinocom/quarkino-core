import type { SettingValue } from "../../../../models/settings/setting.types.js";
import {
  organizationById,
  resolveSettingValues,
  resolveSettingValuesOfEveryOrganization,
} from "../../../settings/setting-resolution.js";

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

const KEYS = [IDLE_MINUTES_SETTING, IDLE_WARNING_MINUTES_SETTING, REOPEN_MINUTES_SETTING] as const;

/** The timings a set of resolved values gives, each held to its bounds. */
function timingsFrom(values: ReadonlyMap<string, SettingValue>): ChatTimings {
  const idleMinutes = minutes(values.get(IDLE_MINUTES_SETTING), IDLE_MINUTES);
  const lead = Math.min(
    minutes(values.get(IDLE_WARNING_MINUTES_SETTING), IDLE_WARNING_MINUTES),
    idleMinutes - 1,
  );
  return {
    idleMs: idleMinutes * MINUTE_MS,
    warnAfterMs: (idleMinutes - lead) * MINUTE_MS,
    reopenMs: minutes(values.get(REOPEN_MINUTES_SETTING), REOPEN_MINUTES) * MINUTE_MS,
  };
}

/** The organisation's chat timings, each held to its bounds. */
export async function chatTimingsOf(organizationId: string): Promise<ChatTimings> {
  return timingsFrom(await resolveSettingValues(KEYS, organizationById(organizationId)));
}

/** Every organisation's chat timings: the instance's, and each organisation's that answers differently. */
export interface EveryChatTimings {
  instance: ChatTimings;
  /** Only the organisations with an override of their own; every other one runs on `instance`. */
  organizations: Map<string, ChatTimings>;
  /** One organisation's timings. */
  of(organizationId: string): ChatTimings;
}

/**
 * Every organisation's chat timings in two reads, whatever their number: what
 * the idle sweep asks its due rows by (`idle.service.ts`).
 */
export async function everyChatTimings(): Promise<EveryChatTimings> {
  const values = await resolveSettingValuesOfEveryOrganization(KEYS);
  const instance = timingsFrom(values.instance);
  const organizations = new Map(
    [...values.organizations].map(([id, own]) => [id, timingsFrom(own)] as const),
  );
  return {
    instance,
    organizations,
    of: (organizationId) => organizations.get(organizationId) ?? instance,
  };
}
