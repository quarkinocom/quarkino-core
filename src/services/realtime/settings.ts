import { resolveSettingValues } from "../settings/setting-resolution.js";

/**
 * The instance's settings for live connections (M81 T81.3, T81.4), group
 * `realtime`. A value outside its range is the nearest one inside it, and one
 * that is not a number is the default: a connection is never left without a
 * heartbeat, and a process never without a ceiling, because somebody typed a
 * word.
 *
 * Read when a connection opens and never cached here: a ceiling an operator
 * lowers holds the next connection, with no restart (T81.4 AC7).
 */
export const REALTIME_HEARTBEAT_KEY = "realtime_heartbeat_seconds";
export const REALTIME_RECHECK_KEY = "realtime_recheck_seconds";
export const REALTIME_MAX_PER_USER_KEY = "realtime_max_connections_per_user";
export const REALTIME_MAX_PER_PROCESS_KEY = "realtime_max_connections_per_process";
export const REALTIME_MAX_TOPICS_KEY = "realtime_max_topics_per_connection";
export const REALTIME_MAX_MINUTES_KEY = "realtime_max_connection_minutes";

/**
 * The most topics one connection may ever carry, whatever the setting says:
 * the query string, a ticket's list and the connection's cursor are all sized
 * for sixteen. The setting lowers it and cannot raise it.
 */
export const TOPICS_CEILING = 16;

export const REALTIME_RANGES = {
  [REALTIME_HEARTBEAT_KEY]: { min: 1, max: 120, fallback: 15 },
  [REALTIME_RECHECK_KEY]: { min: 1, max: 3_600, fallback: 60 },
  [REALTIME_MAX_PER_USER_KEY]: { min: 1, max: 1_000, fallback: 5 },
  [REALTIME_MAX_PER_PROCESS_KEY]: { min: 1, max: 100_000, fallback: 2_000 },
  [REALTIME_MAX_TOPICS_KEY]: { min: 1, max: TOPICS_CEILING, fallback: TOPICS_CEILING },
  [REALTIME_MAX_MINUTES_KEY]: { min: 1, max: 1_440, fallback: 60 },
} as const;

export type RealtimeSettingKey = keyof typeof REALTIME_RANGES;

export interface RealtimeSettings {
  readonly heartbeatMs: number;
  readonly recheckMs: number;
  /** Open connections one person may hold, across every API process. */
  readonly maxPerUser: number;
  /** Open connections one API process holds, whoever they are. */
  readonly maxPerProcess: number;
  readonly maxTopics: number;
  /** How long a connection lives at most, whatever its session's token says. */
  readonly maxConnectionMs: number;
}

function within(raw: unknown, range: { min: number; max: number; fallback: number }): number {
  const value = typeof raw === "number" && Number.isFinite(raw) ? raw : range.fallback;
  return Math.min(Math.max(Math.trunc(value), range.min), range.max);
}

/** The settings in effect, in the units an operator typed them in. */
export async function readRealtimeSettings(): Promise<Record<RealtimeSettingKey, number>> {
  const keys = Object.keys(REALTIME_RANGES) as RealtimeSettingKey[];
  const values = await resolveSettingValues(keys);
  return Object.fromEntries(
    keys.map((key) => [key, within(values.get(key), REALTIME_RANGES[key])]),
  ) as Record<RealtimeSettingKey, number>;
}

export async function getRealtimeSettings(): Promise<RealtimeSettings> {
  const values = await readRealtimeSettings();
  return {
    heartbeatMs: values[REALTIME_HEARTBEAT_KEY] * 1_000,
    recheckMs: values[REALTIME_RECHECK_KEY] * 1_000,
    maxPerUser: values[REALTIME_MAX_PER_USER_KEY],
    maxPerProcess: values[REALTIME_MAX_PER_PROCESS_KEY],
    maxTopics: values[REALTIME_MAX_TOPICS_KEY],
    maxConnectionMs: values[REALTIME_MAX_MINUTES_KEY] * 60_000,
  };
}

/**
 * When a connection ends: with its session's access token, and no later than
 * the instance lets any connection live (T81.4). Either way the client is told
 * `rt.reauth`, refreshes and comes back with its cursor, so nobody holds one
 * connection for a day, and a process is never the only one that knows a
 * person.
 */
export function connectionEndsAt(
  tokenExpiresAt: number | null,
  settings: Pick<RealtimeSettings, "maxConnectionMs">,
  now = Date.now(),
): number {
  const oldest = now + settings.maxConnectionMs;
  return tokenExpiresAt === null ? oldest : Math.min(tokenExpiresAt, oldest);
}
