import {
  resolveSettingValue,
  resolveSettingValues,
  type OrganizationContext,
} from "./setting-resolution.js";

/**
 * The tunable numbers behind content engagement (M44).
 *
 * Settings rather than constants for the same reason the UGC thresholds are:
 * an operator watching a number look wrong should be able to change it from the
 * panel, and the value a deployment actually runs with should be visible where
 * its other configuration is. Every read is clamped and every one has a
 * documented default, so an unset — or mistyped — key is the default rather
 * than a 500.
 */

export const VISIT_DEDUPE_WINDOW_MINUTES_KEY = "visit_dedupe_window_minutes";
export const VISIT_SALT_ROTATION_DAYS_KEY = "visit_salt_rotation_days";
export const VISIT_AGGREGATION_BATCH_DAYS_KEY = "visit_aggregation_batch_days";
export const VISIT_RETENTION_DAYS_KEY = "visit_retention_days";
export const VISIT_TRENDING_WINDOW_DAYS_KEY = "visit_trending_window_days";
export const REACTION_RATE_PER_MINUTE_KEY = "engagement_reactions_per_minute";

/**
 * Twelve hours. Long enough that a reader who opens a piece in the morning and
 * again after lunch counts once, short enough that "reads today" still means
 * something. It is deliberately shorter than the salt rotation below — a window
 * longer than the rotation cannot be honoured, and the resolver says so rather
 * than pretending.
 */
export const DEFAULT_VISIT_DEDUPE_WINDOW_MINUTES = 12 * 60;

/** Thirty days. The bound on how long any anonymous hash stays correlatable. */
export const DEFAULT_VISIT_SALT_ROTATION_DAYS = 30;

/**
 * How many days one aggregation run may fold.
 *
 * A bound rather than "everything outstanding", so a backlog — an instance that
 * had its worker off for a month — is worked off across runs instead of in one
 * transaction that holds a connection for minutes (T44.1b AC3).
 */
export const DEFAULT_VISIT_AGGREGATION_BATCH_DAYS = 7;

/**
 * How many days of the daily series a trending score is summed over (M55 T55.6).
 *
 * Seven, so "popular now" means the week and not the year — the whole complaint
 * the task opens with. It is a SETTING and deliberately not a request
 * parameter: a caller who could name an arbitrary window would be asking a
 * question no materialised column can answer, and the only way to answer it
 * would be the per-request aggregation over `entry_visit_daily` that AC3
 * forbids. A second window is a second column, not a second parameter (AC7).
 */
export const DEFAULT_VISIT_TRENDING_WINDOW_DAYS = 7;

/** How long a raw visit row lives. Mirrored in `retention/policy.ts`, which is the authority. */
export const DEFAULT_VISIT_RETENTION_DAYS = 90;

/**
 * Reactions one account may register per minute.
 *
 * Twenty is well above a person clicking through a listing and well below a
 * script. Since D44.4 every engagement action carries an account, so this is a
 * per-ACTOR limit and not an address guess.
 */
export const DEFAULT_REACTION_RATE_PER_MINUTE = 20;

function toClampedInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.floor(n), min), max);
}

export interface VisitConfig {
  /** The deduplication bucket, in minutes. */
  dedupeWindowMinutes: number;
  /** How often the visitor salt is replaced, in days. */
  saltRotationDays: number;
  /** How many days one aggregation run may fold. */
  aggregationBatchDays: number;
  /** How many days of the daily series the trending score sums (M55 T55.6). */
  trendingWindowDays: number;
}

/**
 * The visit-counting configuration, already reconciled.
 *
 * The reconciliation is the part worth reading: a dedupe window longer than the
 * salt rotation is not a window anyone can honour, because the key it
 * deduplicates on stops existing when the salt turns over. Rather than accept
 * the number and quietly under-deduplicate, it is clamped to the rotation and
 * the limitation is documented (`docs/content-engagement.md`).
 */
export async function getVisitConfig(
  organization?: OrganizationContext | null,
): Promise<VisitConfig> {
  const byKey = await resolveSettingValues(
    [
      VISIT_DEDUPE_WINDOW_MINUTES_KEY,
      VISIT_SALT_ROTATION_DAYS_KEY,
      VISIT_AGGREGATION_BATCH_DAYS_KEY,
      VISIT_TRENDING_WINDOW_DAYS_KEY,
    ],
    organization,
  );

  const saltRotationDays = toClampedInt(
    byKey.get(VISIT_SALT_ROTATION_DAYS_KEY),
    DEFAULT_VISIT_SALT_ROTATION_DAYS,
    1,
    365,
  );
  const requestedWindow = toClampedInt(
    byKey.get(VISIT_DEDUPE_WINDOW_MINUTES_KEY),
    DEFAULT_VISIT_DEDUPE_WINDOW_MINUTES,
    1,
    365 * 24 * 60,
  );
  return {
    dedupeWindowMinutes: Math.min(requestedWindow, saltRotationDays * 24 * 60),
    saltRotationDays,
    aggregationBatchDays: toClampedInt(
      byKey.get(VISIT_AGGREGATION_BATCH_DAYS_KEY),
      DEFAULT_VISIT_AGGREGATION_BATCH_DAYS,
      1,
      90,
    ),
    // Bounded above by the visit retention: a window longer than the rows live
    // would sum days that have already been deleted and quietly shrink as the
    // retention sweep caught up, which is a number that changes for a reason
    // nobody watching the catalogue could see.
    trendingWindowDays: toClampedInt(
      byKey.get(VISIT_TRENDING_WINDOW_DAYS_KEY),
      DEFAULT_VISIT_TRENDING_WINDOW_DAYS,
      1,
      DEFAULT_VISIT_RETENTION_DAYS,
    ),
  };
}

/**
 * Depth beacons one visitor key may send per minute (M66 T66.1 AC 7).
 *
 * Higher than the reaction limit and for a different reason: a reaction is a
 * deliberate act and a beacon is sent by the page itself, several times, as
 * somebody reads. The limit is not there to shape normal use — it is there
 * because this is an UNAUTHENTICATED endpoint that writes, and an unbounded
 * one of those is a denial-of-service surface whoever finds it.
 */
export const DEPTH_BEACON_RATE_PER_MINUTE = 60;

/** Reactions one account may register per minute (T44.2b AC5). */
export async function getReactionRatePerMinute(
  organization?: OrganizationContext | null,
): Promise<number> {
  const value = await resolveSettingValue(REACTION_RATE_PER_MINUTE_KEY, organization);
  return toClampedInt(value, DEFAULT_REACTION_RATE_PER_MINUTE, 1, 10_000);
}
