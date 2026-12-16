import { clampDepth, type DepthClaim } from "./visit-depth.js";
import { createSetting, updateSetting } from "../../repositories/settings/setting.repository.js";
import { resolveSettingValue } from "../settings/setting-resolution.js";
import {
  earliestVisitAt,
  firstMeasuredBotDay,
  foldVisitsForDay,
  mergeGuestVisits,
  recordVisitDepth,
  recordVisitRow,
  refreshCachedViewCounts,
  refreshTrendingScores,
  type TrendingRefresh,
} from "../../repositories/content/visit.repository.js";
import { contentEngagementQueue } from "../../lib/queue/queues.js";
import { logger } from "../../lib/logger.js";
import { civilDayKey } from "../reports/period.js";
import { getReportTimeZone } from "../settings/report-settings.js";
import { getVisitConfig } from "../settings/engagement-settings.js";
import { normaliseAddress } from "../security/ip-address.js";
import { classifyVisitor } from "./bot-classifier.js";
import { activeVisitorSalt, rotateVisitorSaltIfDue, visitorHash } from "./visitor-salt.service.js";

/**
 * Counting reads without writing on the read path (M44 T44.1).
 *
 * ## What the count can and cannot know
 *
 * This is written down rather than assumed, because a metric whose limits are
 * undocumented is a metric somebody will over-read.
 *
 * It CAN say: how many distinct readers opened this entry on this day, within
 * the deduplication window, in this locale — and, per T44.1c, the same figure
 * summed across the translation group.
 *
 * It CANNOT say: who they were, unless they were signed in; whether two reads
 * either side of a salt rotation were the same person (deliberately — see
 * `visitor-salt.service.ts`); or how much of the piece was actually read
 * (IDEA-44.2).
 *
 * Since M55 T55.2a it CAN say whether a read announced itself as a program —
 * `is_bot` on the row — but not whether one that announced itself as a browser
 * was telling the truth. A crawler copying a real user-agent is invisible here,
 * and verifying it needs reverse DNS on the address (IDEA-55.4). It also does
 * not include today: the cached total on the entry counts CLOSED days, because
 * the fold is what produces it.
 *
 * ## Why nothing here happens on the request
 *
 * `enqueueVisit` is what a read path calls, and it does one thing — hand a
 * small payload to a queue. The hashing, the settings read and the insert all
 * happen in the worker. That is the whole of T44.1a AC1: a read's latency must
 * not move because counting was switched on.
 */

/** The cursor naming the last day fully folded into the daily series. */
export const VISIT_AGGREGATION_CURSOR_KEY = "visit_aggregation_cursor";

/**
 * The first day whose crawler figure was measured (M55 T55.2b AC4).
 *
 * A setting rather than a query, and written exactly once. Every view figure in
 * the system predates classification, so a chart that bends on the day this
 * started needs the date attached to it — a discontinuity with no date beside
 * it reads as a change in readership rather than a change in measurement.
 *
 * Derived from the same fold that writes the column, so the two cannot disagree
 * about when measurement began. Read as `YYYY-MM-DD`, or null before any day
 * has been measured.
 */
export const VISIT_BOT_FILTERING_SINCE_KEY = "visit_bot_filtering_since";

/** What a read path hands over. Deliberately small, and carries no raw identifier. */
export interface VisitSignal {
  entryId: string;
  locale: string;
  /** The account, when the reader is signed in. */
  userId: string | null;
  /** The request address. HASHED in the worker and never stored — see below. */
  address: string | null;
  /**
   * The `User-Agent` header, when the request sent one.
   *
   * CLASSIFIED in the worker and never stored (M55 T55.2a). What lands on the
   * row is one boolean about software; the string itself is a fingerprinting
   * surface and reaches no column, no log line and no error payload. It travels
   * in the job payload only, which is deleted on completion, and alongside the
   * raw address that has always travelled the same way.
   */
  userAgent: string | null;
}

/** The job name the queue uses for one recorded read. */
export const VISIT_JOB = "record-visit";
/** The job name for attributing a signing-in visitor's anonymous reads (T44.1d). */
export const VISIT_MERGE_JOB = "merge-visits";

/** What a completed sign-in hands over. Carries no token and no raw identifier beyond the address. */
export interface VisitMergeSignal {
  userId: string;
  address: string | null;
}

/**
 * Hand a read to the queue and return.
 *
 * Never throws, and never awaits anything but the enqueue: a counter that can
 * fail a page render is worse than no counter. A dropped signal costs one
 * uncounted read, which is a rounding error against a number that is
 * deduplicated anyway.
 */
export async function enqueueVisit(signal: VisitSignal): Promise<void> {
  try {
    await contentEngagementQueue.add(VISIT_JOB, signal, {
      // A read is worth at most one retry: by the third attempt the window it
      // belongs to may well have closed, and the row would land in the wrong
      // bucket. Losing it is the better failure.
      attempts: 2,
      removeOnComplete: true,
    });
  } catch (error) {
    logger.warn({ err: error, entryId: signal.entryId }, "could not enqueue a content visit");
  }
}

/**
 * Ask for a signing-in visitor's anonymous reads to be attributed to them.
 *
 * Enqueued rather than done inline for the same reason the read is: a sign-in
 * must not get slower because a counter is being tidied, and a merge that fails
 * must not be able to fail the sign-in with it.
 */
export async function enqueueVisitMerge(signal: VisitMergeSignal): Promise<void> {
  if (!signal.address) return;
  try {
    await contentEngagementQueue.add(VISIT_MERGE_JOB, signal, {
      // Idempotent at the repository (after one run no row carries the guest
      // key), so retrying costs nothing and losing it costs an attribution.
      attempts: 3,
      removeOnComplete: true,
    });
  } catch (error) {
    logger.warn({ err: error, userId: signal.userId }, "could not enqueue a visit merge");
  }
}

/** The start of the deduplication bucket an instant falls in. */
export function windowStartFor(at: Date, windowMinutes: number): Date {
  const ms = windowMinutes * 60 * 1000;
  return new Date(Math.floor(at.getTime() / ms) * ms);
}

/**
 * Resolve the dedupe key for one signal.
 *
 * A signed-in reader is keyed by their account and NO visitor hash is computed
 * or stored (AC5) — hashing an address we do not need would be collecting an
 * identifier for no purpose, which is the shape of the mistake this whole task
 * is written against. An anonymous reader is keyed by the rotating hash. A
 * reader with neither — no session and no address, which happens behind a
 * misconfigured proxy — is not counted at all rather than counted as everyone.
 */
export async function dedupeKeyFor(signal: VisitSignal): Promise<string | null> {
  if (signal.userId) return `u:${signal.userId}`;
  if (!signal.address) return null;
  const salt = await activeVisitorSalt();
  return `v:${visitorHash(normaliseAddress(signal.address), salt.secret)}`;
}

/**
 * Write one visit. Called by the worker, never by a request.
 *
 * Returns whether the row was new — a repeat read inside the window resolves to
 * `false` without an error, because it is the ordinary case rather than a
 * problem.
 */
export async function recordVisit(signal: VisitSignal, at: Date = new Date()): Promise<boolean> {
  const dedupeKey = await dedupeKeyFor(signal);
  if (!dedupeKey) return false;
  const { dedupeWindowMinutes } = await getVisitConfig();
  return recordVisitRow({
    entryId: signal.entryId,
    locale: signal.locale,
    dedupeKey,
    userId: signal.userId,
    windowStart: windowStartFor(at, dedupeWindowMinutes),
    visitedAt: at,
    // In the worker, never on the request (AC6). Pure and synchronous, so it
    // cannot fail the visit it is describing.
    isBot: classifyVisitor(signal.userAgent),
  });
}

/** `YYYY-MM-DD` for an instant, in the reporting zone. Always Gregorian. */

/** The day before `day`, as a key. Dates are civil, so the arithmetic is on UTC midnight. */
/** `day` less `n` whole days, in the same `YYYY-MM-DD` civil spelling. */
function minusDays(day: string, n: number): string {
  const at = new Date(`${day}T00:00:00.000Z`);
  at.setUTCDate(at.getUTCDate() - n);
  return at.toISOString().slice(0, 10);
}
function nextDay(day: string): string {
  const at = new Date(`${day}T00:00:00.000Z`);
  at.setUTCDate(at.getUTCDate() + 1);
  return at.toISOString().slice(0, 10);
}

export interface AggregationResult {
  /** Days folded this run. */
  days: string[];
  /** Entries whose cached total changed. */
  refreshed: number;
}

/**
 * Fold every CLOSED day the cursor has not reached yet, bounded per run.
 *
 * ## Why only closed days
 *
 * A day still in progress would be folded, then folded again tomorrow with a
 * different answer — and any report that read the first number would have read
 * a figure that later changed without anything having gone wrong. So the fold
 * stops at yesterday, and today's reads live in `entry_visits` until midnight
 * passes in the shop's zone.
 *
 * ## Why a cursor and not "days with unaggregated rows"
 *
 * Because the raw rows are purgeable. A run that looked for work by scanning
 * `entry_visits` would stop seeing a day the moment it was purged and, worse,
 * would re-fold a partially-purged day to a number lower than the truth. The
 * cursor means each day is folded once, from complete data, and then never
 * revisited.
 */
export async function runVisitAggregation(now: Date = new Date()): Promise<AggregationResult> {
  const timeZone = await getReportTimeZone();
  const { aggregationBatchDays } = await getVisitConfig();

  const today = civilDayKey(now, timeZone);
  const cursorRow = await resolveSettingValue(VISIT_AGGREGATION_CURSOR_KEY);
  const cursor = typeof cursorRow === "string" ? cursorRow : null;

  // With no cursor, start from the oldest recorded read rather than from the
  // beginning of time — an instance switching this on should not walk a decade
  // of empty days before it reaches its first row.
  let from: string;
  if (cursor) {
    from = nextDay(cursor);
  } else {
    const earliest = await earliestVisitAt();
    if (!earliest) return { days: [], refreshed: 0 };
    from = civilDayKey(earliest, timeZone);
  }

  const days: string[] = [];
  let day = from;
  while (day < today && days.length < aggregationBatchDays) {
    await foldVisitsForDay(day, timeZone);
    days.push(day);
    day = nextDay(day);
  }
  if (days.length === 0) return { days: [], refreshed: 0 };

  await recordBotFilteringStart(days);
  const refreshed = await refreshCachedViewCounts();
  // The cursor advances LAST. An interrupted run therefore re-folds the days it
  // had already done, which is free — the fold writes absolutely — and never
  // skips one, which would lose them permanently (AC5).
  const reached = days[days.length - 1]!;
  // `upsertSetting` deliberately does NOT overwrite — it is the seed helper, and
  // its job is to leave an operator's edit alone. This value is not an
  // operator's, so it is written explicitly. The sweep runs at concurrency 1
  // and is the only writer, so the read-then-write above races with nothing.
  if (cursorRow) {
    await updateSetting(VISIT_AGGREGATION_CURSOR_KEY, { value: reached });
  } else {
    await createSetting(VISIT_AGGREGATION_CURSOR_KEY, {
      group: "content",
      label: "Last day folded into the content view series",
      type: "TEXT",
      value: reached,
      isPublic: false,
    });
  }
  return { days, refreshed };
}

/**
 * Note the first day a crawler figure was measured, once and never again.
 *
 * Bounded to the days this run folded, and short-circuited the moment the
 * setting exists — which after the first classified day is every run. It is
 * written here rather than at deploy because the honest answer is the first day
 * the DATA supports, not the day the code shipped: an instance whose worker was
 * down for a week began measuring when it came back.
 */
async function recordBotFilteringStart(days: string[]): Promise<void> {
  const existing = await resolveSettingValue(VISIT_BOT_FILTERING_SINCE_KEY);
  if (existing) return;
  const first = await firstMeasuredBotDay(days);
  if (!first) return;
  await createSetting(VISIT_BOT_FILTERING_SINCE_KEY, {
    group: "content",
    label: "First day crawler reads were told apart from human ones",
    type: "TEXT",
    value: first.toISOString().slice(0, 10),
    isPublic: false,
  });
}

/**
 * When crawler filtering began, or null if it has not.
 *
 * `null` is a real answer and every reader has to render it as *unknown* rather
 * than as a date or as zero — the figure it qualifies was not measured, and a
 * blank is what says so (T55.2b AC1, on `returns_by_product`'s precedent).
 */
export async function getBotFilteringSince(): Promise<string | null> {
  const row = await resolveSettingValue(VISIT_BOT_FILTERING_SINCE_KEY);
  return typeof row === "string" ? row : null;
}

/**
 * Recompute the trending scores (M55 T55.6).
 *
 * On EVERY sweep, not only on one that folded a day. The fold happens once per
 * civil day and then does nothing until the next one, so a trending refresh
 * hung off it would be at most daily — and the window slides whether or not a
 * day was folded, because the oldest day in it drops out. Running it every
 * sweep is what makes the staleness the listing declares (AC4) the sweep
 * interval rather than a day, and it is affordable precisely because the score
 * is written absolutely: a run over an unchanged window rewrites the same
 * numbers.
 *
 * The window is the last `trendingWindowDays` CLOSED days. Today has no row in
 * `entry_visit_daily` — the fold only ever handles days that have ended — so
 * `day >= today - N` names exactly N days and never a partial one.
 */
export async function refreshTrending(now: Date = new Date()): Promise<TrendingRefresh> {
  const timeZone = await getReportTimeZone();
  const { trendingWindowDays } = await getVisitConfig();
  const from = minusDays(civilDayKey(now, timeZone), trendingWindowDays);
  return refreshTrendingScores(from, now);
}

/** Rotate the visitor salt when it is due. Runs on the same sweep as the fold. */
export async function runVisitorSaltRotation(now: Date = new Date()): Promise<boolean> {
  const { saltRotationDays } = await getVisitConfig();
  const { rotated } = await rotateVisitorSaltIfDue(saltRotationDays, now);
  return rotated;
}

/**
 * Attribute a signing-in visitor's anonymous reads to their account (T44.1d).
 *
 * The cart merge is the precedent, and the shape is the same: the guest key is
 * recomputed from the request that is signing in, and only what that key can
 * still address is moved. Bounded by the salt's age, because a hash taken under
 * a retired salt cannot be recomputed — which is the documented limit, not a
 * bug.
 *
 * Never throws. A sign-in must not fail because a counter could not be tidied.
 */
export async function mergeVisitsOnSignIn(
  userId: string,
  address: string | null,
): Promise<{ moved: number; collapsed: number }> {
  const empty = { moved: 0, collapsed: 0 };
  if (!address) return empty;
  try {
    const salt = await activeVisitorSalt();
    const guestKey = `v:${visitorHash(normaliseAddress(address), salt.secret)}`;
    return await mergeGuestVisits(guestKey, userId, salt.createdAt);
  } catch (error) {
    logger.warn({ err: error, userId }, "could not merge guest content visits on sign-in");
    return empty;
  }
}

/**
 * Record how far a read got (M66 T66.1, #427).
 *
 * 🔒 **The same dedupe key, computed the same way** (AC 6). The beacon carries
 * no identifier of its own: a signed-in reader is `u:<id>` and an anonymous one
 * is the rotating `v:<hash>`, exactly as the visit itself was keyed. A second
 * derivation here would be a second way to recognise a visitor, which is the
 * shape of mistake this whole area was built against.
 *
 * Returns whether a visit row was actually updated. `false` is the ordinary
 * case, not an error: the visit may have been outside the dedupe window, may
 * have been purged, or may never have existed because somebody posted a beacon
 * for a page they did not open. None of those is worth failing a request over —
 * and none of them creates a row (see `recordVisitDepth`).
 *
 * 🔴 The corollary, stated because a report must not assume otherwise: a
 * measurement that can silently fail is one the series must describe as
 * partial. Depth is reported over the reads that HAVE a depth, and the fold
 * says so.
 */
export async function recordDepth(
  signal: VisitSignal,
  claim: DepthClaim,
  at: Date = new Date(),
): Promise<boolean> {
  const dedupeKey = await dedupeKeyFor(signal);
  if (!dedupeKey) return false;
  const { dwellSeconds, scrollDepth, clamped } = clampDepth(claim);
  // Nothing usable was claimed. Writing zeroes would turn a client that reports
  // nothing into a reader who bounced instantly.
  if (dwellSeconds === null && scrollDepth === null) return false;

  const { dedupeWindowMinutes } = await getVisitConfig();
  return recordVisitDepth({
    entryId: signal.entryId,
    dedupeKey,
    windowStart: windowStartFor(at, dedupeWindowMinutes),
    dwellSeconds,
    scrollDepth,
    clamped,
  });
}
