import { createHash } from "node:crypto";
import type { Redis } from "ioredis";
import { createRedisConnection } from "../../lib/queue/connection.js";
import type { PeriodOptions, Granularity } from "./period.js";
import type { ReportDataset, ReportDefinition, ReportResult, ReportWindow } from "./types.js";

/**
 * Period-aware report caching (M43 T43.1c).
 *
 * ## Why a TTL alone is wrong in both directions
 *
 * A report over a CLOSED period — one whose window ended before now — cannot
 * change. Expiring it after sixty seconds throws away an answer that is
 * permanent, and re-runs a year-wide aggregate to get the same numbers back.
 * A report over the OPEN current period changes constantly, and caching it for
 * an hour serves a stale answer to somebody watching today's revenue. The
 * precedent got this right with a cache table keyed on the PERIOD rather than
 * a blob keyed on a timestamp, and the distinction is the whole design here.
 *
 * ## What is in the key, and why each part must be
 *
 *   report · filters · granularity · window · timezone · calendar ·
 *   organisation · record scope · dataset epoch
 *
 * - **timezone and calendar** (#534, D43.1). A cached Esfand result served to a
 *   Gregorian request is a wrong number that looks right. #534 could not add
 *   these to a key because nothing was cached — the endpoints sent
 *   `Cache-Control: no-store` and read the database every call. This is the
 *   moment a key exists, so both go in it.
 * - **organisation and record scope.** A key without them hands one operator
 *   another's totals on the next request. This is the single most damaging bug
 *   available in this milestone and it has its own named test.
 * - **the dataset epoch.** How invalidation works here: instead of hunting the
 *   keys a backdated order affects — which means knowing every period it could
 *   fall in — a writing path bumps a counter, and every key derived from it
 *   becomes unreachable at once. Coarse on purpose: over-invalidating a report
 *   costs a re-query, and under-invalidating it prints a wrong number.
 *
 * ## Redis, not a table
 *
 * The dashboard's widget cache is Redis and degrades to a no-op when it is
 * down; this does the same, so a report always answers. "Cached indefinitely"
 * therefore means "until evicted or invalidated" — a cache property, not a
 * correctness one, because every entry can be recomputed from the rows.
 */

const KEY_PREFIX = "report:v1:";

/**
 * How long a CLOSED period's answer is kept: twenty-four hours.
 *
 * The axis is not the report family, it is closed versus open. A closed period
 * changes only by a backdated write, and every such write bumps this
 * organisation's dataset epoch — see `invalidation.ts` for the enumerated list
 * — so the entry does not have to expire to stay correct. The TTL is a
 * housekeeping bound on entries nobody will ask for again, not a freshness
 * control.
 */
export const CLOSED_PERIOD_TTL = 60 * 60 * 24;

let client: Redis | null | undefined;

function getClient(): Redis | null {
  if (client === undefined) {
    try {
      client = createRedisConnection();
      client.on("error", () => {});
    } catch {
      client = null;
    }
  }
  return client;
}

/** Test seam — drop the memoised connection so a suite can swap it. */
export function resetReportCacheClient(): void {
  client = undefined;
}

/** Deterministic, order-independent hash of the filter object. */
function hashFilters(filters: Record<string, unknown>): string {
  const canonical = JSON.stringify(filters, Object.keys(filters).sort());
  return createHash("sha1").update(canonical).digest("hex").slice(0, 16);
}

/** The counter a writing path bumps to retire a dataset's cached answers. */
function epochKey(organizationId: string, dataset: ReportDataset): string {
  return `${KEY_PREFIX}epoch:${organizationId}:${dataset}`;
}

async function readEpoch(organizationId: string, dataset: ReportDataset): Promise<string> {
  const redis = getClient();
  if (!redis) return "0";
  try {
    return (await redis.get(epochKey(organizationId, dataset))) ?? "0";
  } catch {
    return "0";
  }
}

/**
 * Retire every cached answer for one organisation's dataset (T43.1c AC4).
 *
 * Called from the writing paths that can change a CLOSED period's answer — a
 * backdated order, a refund issued later, a corrected stock movement. Each
 * caller is enumerated at its call site rather than assumed, because "which
 * writes reopen a closed period" is the question indefinite caching depends on.
 */
export async function invalidateReportDataset(
  organizationId: string,
  dataset: ReportDataset,
): Promise<void> {
  const redis = getClient();
  if (!redis) return;
  try {
    await redis.incr(epochKey(organizationId, dataset));
  } catch {
    // Best-effort, like every other cache op here: a failed bump must not fail
    // the write that triggered it. The entry still expires on its own TTL.
  }
}

/** Everything that identifies one cached answer. */
export interface ReportCacheIdentity {
  def: ReportDefinition;
  filters: Record<string, unknown>;
  granularity: Granularity;
  window: ReportWindow;
  period: PeriodOptions;
  organizationId: string;
  /**
   * How the caller's own reach narrows the answer — the resolved record scope
   * plus, for an `:own` caller, who they are. Two operators with different
   * scopes must never share an entry.
   */
  scopeKey: string;
  /** Whether the caller sees the report's personal columns. */
  personalColumns: boolean;
}

export async function reportCacheKey(identity: ReportCacheIdentity): Promise<string> {
  const epoch = await readEpoch(identity.organizationId, identity.def.cachePolicy.dataset);
  const parts = [
    identity.def.key,
    hashFilters(identity.filters),
    identity.granularity,
    `${identity.window.fromDay}_${identity.window.toDay}`,
    identity.period.timeZone,
    identity.period.calendar,
    identity.organizationId,
    identity.scopeKey,
    identity.personalColumns ? "p1" : "p0",
    epoch,
  ];
  return `${KEY_PREFIX}${parts.join("|")}`;
}

/**
 * Is this window CLOSED — over and done — at `now`?
 *
 * "In the past" is not the test the risks section warns about; a backdated
 * order still reopens a closed window, and that is what the epoch handles. All
 * this decides is which lifetime the entry gets.
 */
export function isClosedPeriod(window: ReportWindow, now: Date): boolean {
  return window.to.getTime() < now.getTime();
}

/** The cache envelope: the result, when it was computed, and for how long. */
export interface CachedReport {
  result: ReportResult;
  cachedAt: string;
  /** True when the window had already closed when this was computed. */
  periodClosed: boolean;
}

export async function getCachedReport(key: string): Promise<CachedReport | null> {
  const redis = getClient();
  if (!redis) return null;
  try {
    const raw = await redis.get(key);
    return raw ? (JSON.parse(raw) as CachedReport) : null;
  } catch {
    return null;
  }
}

export async function setCachedReport(
  key: string,
  value: CachedReport,
  ttlSeconds: number,
): Promise<void> {
  const redis = getClient();
  if (!redis) return;
  try {
    await redis.set(key, JSON.stringify(value), "EX", ttlSeconds);
  } catch {
    // best-effort — a failed cache write must never fail the report
  }
}

/** The lifetime an entry gets, from its period and the definition's policy. */
export function cacheTtlFor(def: ReportDefinition, periodClosed: boolean): number {
  return periodClosed ? CLOSED_PERIOD_TTL : def.cachePolicy.openPeriodTtlSeconds;
}
