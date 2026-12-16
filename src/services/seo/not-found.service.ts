import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { logger } from "../../lib/logger.js";
import { resolveSettingValue } from "../settings/setting-resolution.js";
import { NotFoundError } from "../../utils/app-error.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import type { CapabilitySet } from "../authz/capabilities.js";
import { pageMeta } from "../../utils/pagination.js";
import { notFoundListContract } from "../../models/seo/not-found.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { normalisePath } from "./url-path.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import { listDateContext } from "../settings/report-settings.js";

/**
 * The not-found collector (M47 T47.1a).
 *
 * You cannot fix what you cannot see, and a 404 is currently served and
 * forgotten. This turns them into a queue an operator can work: which dead URLs
 * are actually being hit, how often, and — where the browser said so — what is
 * linking to them.
 *
 * ## Three properties, and each one is a design decision rather than a detail
 *
 * **It aggregates.** One row per normalised path with a counter. A crawler
 * hammering a dead URL fifty thousand times produces one row that says fifty
 * thousand. The alternative — a row per request — is the shape the precedent
 * reached for twice (`forwarder_logs`, `rates`) and it makes the table useless
 * and expensive at the same moment.
 *
 * **It is bounded.** A scanner invents thousands of distinct paths in minutes,
 * and every one of them is a distinct key. Without a cap, one afternoon of
 * somebody else's curiosity is a table nobody can query. `MAX_COLLECTED_PATHS`
 * and the eviction sweep below are not a refinement; they are what stops this
 * feature being a liability.
 *
 * **It stores nothing about the visitor.** No IP, no user agent. What fixes a
 * broken link is the path and the referrer; who walked into it is a different
 * question with a consent answer attached. `not-found-collector.test.ts` asserts
 * the absence against a request that carries both, because an intention is not
 * a control.
 */

/** How long a stored referrer may be. Longer arrives truncated. */
export const MAX_REFERRER_LENGTH = 512;

/**
 * How many distinct paths the table holds before the sweep runs.
 *
 * Five thousand is chosen to be large enough that a real site's genuine broken
 * links all fit — a site with five thousand DIFFERENT broken URLs has a
 * migration problem, not a reporting problem — and small enough that the
 * operator queue and the sweep are both trivial queries.
 */
export const DEFAULT_MAX_COLLECTED_PATHS = 5_000;

/**
 * The cap an instance may tune, and the setting that tunes it.
 *
 * A setting rather than a constant for the same reason the retention windows
 * are: the number is a CONTROL over how much of somebody else's port scan this
 * instance is willing to store, and the right value depends on the site. It is
 * also what makes the bound testable against real traffic rather than against a
 * mocked constant — a cap only ever exercised at five thousand is a cap nobody
 * has watched work.
 */
export const NOT_FOUND_MAX_PATHS_KEY = "not_found_max_paths";

/** The floor. Below ten the sweep would evict faster than an operator can read. */
const MIN_MAX_COLLECTED_PATHS = 10;

/**
 * What the sweep evicts down to, as a fraction of the cap.
 *
 * A high/low watermark rather than a hard cap, deliberately: evicting one row
 * per new path would mean a scanner running a `count` and a `delete` on every
 * single request it invents. Evicting ten percent at a time makes the sweep run
 * once per five hundred new paths instead of five hundred times.
 */
const EVICTION_LOW_WATER_RATIO = 0.9;

/**
 * How many hits after a dismissal bring a path back to the queue. `0` — the
 * default — means never.
 *
 * Dismissal is sticky by default because the paths worth dismissing are the
 * ones a scanner will hit again tomorrow, and a queue that refills itself with
 * the same rejected rows is a queue an operator stops reading. An instance that
 * would rather hear about a dismissed path once it gets popular sets this.
 */
export const NOT_FOUND_RESURFACE_KEY = "not_found_resurface_after_hits";

export interface NotFoundActor {
  id: string;
  capabilities: CapabilitySet;
}

/** What the collector is willing to be told about a failed request. */
export interface NotFoundObservation {
  /** The raw request URL. Normalised here, never by the caller. */
  url: string;
  /** The `Referer` header, if the request carried one. */
  referrer?: string | null;
  /** The HTTP method. Only link-shaped methods are collected — see below. */
  method?: string;
}

/**
 * The methods a broken LINK arrives as.
 *
 * A 404 on a `POST` is a scanner probing for an admin panel, not a link
 * somebody needs fixed — it is abuse control's business (T47.3), and collecting
 * it here would fill the operator's link queue with somebody else's port scan.
 */
const COLLECTED_METHODS = new Set(["GET", "HEAD"]);

/**
 * Record one failed request.
 *
 * Never awaited on the response path — see `collectNotFound`. Safe to call
 * concurrently: the create/update race on a brand-new path is resolved by the
 * unique index rather than by a lock.
 */
export async function recordNotFound(observation: NotFoundObservation): Promise<void> {
  const method = (observation.method ?? "GET").toUpperCase();
  if (!COLLECTED_METHODS.has(method)) return;

  const path = normalisePath(observation.url);
  if (!path) return;

  const referrer = normaliseReferrer(observation.referrer);
  const existing = await prisma.notFoundPath.findUnique({
    where: { path },
    select: { id: true, hitCount: true, dismissedAt: true, dismissedAtHitCount: true },
  });

  if (!existing) {
    try {
      await prisma.notFoundPath.create({
        data: { path, hitCount: 1, referrer },
      });
    } catch (error) {
      // Another request created the same brand-new path between the read and
      // the write. That is the expected outcome of two people following the
      // same dead link at once, so it counts rather than failing.
      if (isUniqueViolation(error)) {
        await bump(path, referrer);
        return;
      }
      throw error;
    }
    await evictIfOverCap();
    return;
  }

  await bump(path, referrer);

  // Only a DISMISSED row can resurface, so the settings read happens only for
  // the rows it can affect rather than on every 404.
  if (existing.dismissedAt) {
    await maybeResurface(existing.id, existing.hitCount + 1, existing.dismissedAtHitCount);
  }
}

/**
 * Record a failed request WITHOUT making the response wait for it (T47.1a AC5).
 *
 * The 404 is the product here; the bookkeeping is not. A collector that adds a
 * write to the 404 path would make the cheapest response in the system one of
 * the more expensive ones, and would hand a scanner a way to slow the site down
 * by asking for things that do not exist.
 */
export function collectNotFound(observation: NotFoundObservation): void {
  void recordNotFound(observation).catch((error: unknown) => {
    // Deliberately swallowed after logging: a collector that cannot write must
    // never turn a 404 into a 500.
    logger.warn({ err: error, url: observation.url }, "not-found collector failed to record");
  });
}

/** Increment the counter and refresh what we know about the path. */
async function bump(path: string, referrer: string | null): Promise<void> {
  await prisma.notFoundPath.updateMany({
    where: { path },
    data: {
      hitCount: { increment: 1 },
      lastSeenAt: new Date(),
      // A null referrer does NOT erase the one already stored: a typed URL
      // arriving after a linked one should not lose the link that caused it.
      ...(referrer ? { referrer } : {}),
    },
  });
}

/** Bring a dismissed path back once it has been hit enough times since. */
async function maybeResurface(
  id: string,
  hitCount: number,
  dismissedAtHitCount: number | null,
): Promise<void> {
  const threshold = await getResurfaceAfterHits();
  if (threshold <= 0) return;
  const since = hitCount - (dismissedAtHitCount ?? 0);
  if (since < threshold) return;
  await prisma.notFoundPath.update({
    where: { id },
    data: { dismissedAt: null, dismissedAtHitCount: null },
  });
}

/** How many post-dismissal hits bring a path back. Clamped; `0` disables. */
export async function getResurfaceAfterHits(): Promise<number> {
  const row = await resolveSettingValue(NOT_FOUND_RESURFACE_KEY);
  const parsed = typeof row === "number" ? row : Number(row);
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  return Math.floor(parsed);
}

/**
 * Keep the table bounded (T47.1a AC4).
 *
 * Runs only after a NEW path was created, because that is the only thing that
 * grows the table. Evicts the least useful rows first — fewest hits, then
 * least recently seen — which is exactly the scanner's own output: a thousand
 * paths hit once each, never again.
 *
 * Dismissed rows are evicted LAST, and the reason is that a dismissal is an
 * operator decision. Evicting it would let a dismissed path return as a fresh
 * row the next time the scanner runs, which is the behaviour the dismissal was
 * expressing a preference against.
 */
export async function evictIfOverCap(): Promise<number> {
  const cap = await getMaxCollectedPaths();
  const total = await prisma.notFoundPath.count();
  if (total <= cap) return 0;

  const lowWater = Math.max(1, Math.floor(cap * EVICTION_LOW_WATER_RATIO));
  const doomed = await prisma.notFoundPath.findMany({
    orderBy: [
      // Undismissed first: a dismissal is an operator decision, and evicting it
      // would let the path return as a fresh row on the scanner's next pass —
      // which is the behaviour the dismissal was expressing a preference
      // against. Dismissed rows go only when nothing else is left.
      { dismissedAt: { sort: "asc", nulls: "first" } },
      { hitCount: "asc" },
      { lastSeenAt: "asc" },
      // Total, so the eviction is decided by the policy above and not by the
      // plan (#697). All three keys tie readily — a scan that files a hundred
      // paths in one pass gives them one `hitCount`, one `lastSeenAt` and no
      // dismissal — and a tie leaves Postgres free to evict either row. Nothing
      // is lost that the cap did not condemn, but WHICH of two equally-ranked
      // paths survives stops being arbitrary.
      { id: "asc" },
    ],
    take: total - lowWater,
    select: { id: true },
  });
  if (doomed.length === 0) return 0;

  const removed = await prisma.notFoundPath.deleteMany({
    where: { id: { in: doomed.map((row) => row.id) } },
  });
  logger.info(
    { removed: removed.count, total, cap, lowWater },
    "not-found collector evicted the least-hit paths to stay within its cap",
  );
  return removed.count;
}

/** The configured cap on distinct collected paths, clamped to its floor. */
export async function getMaxCollectedPaths(): Promise<number> {
  const row = await resolveSettingValue(NOT_FOUND_MAX_PATHS_KEY);
  const parsed = typeof row === "number" ? row : Number(row);
  if (!Number.isFinite(parsed)) return DEFAULT_MAX_COLLECTED_PATHS;
  return Math.max(Math.floor(parsed), MIN_MAX_COLLECTED_PATHS);
}

/** Trim a referrer to what is storable, or drop it entirely. */
function normaliseReferrer(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed.length > MAX_REFERRER_LENGTH ? trimmed.slice(0, MAX_REFERRER_LENGTH) : trimmed;
}

// --- The operator surface -------------------------------------------------

export interface NotFoundListQuery extends ListQueryInput {
  /** `false` (the default) hides dismissed paths; `true` shows only those. */
  dismissed?: boolean;
  /** Substring match on the path. */
  search?: string;
}

/**
 * The queue, busiest first.
 *
 * Sorted by hit count and not by recency, because the question an operator is
 * answering is "which broken link is costing the most", and the answer to that
 * is never the most recent one.
 */
export async function listNotFoundPaths(query: NotFoundListQuery = {}) {
  // One `where` for the rows and the count, from the contract — a total
  // computed from a different predicate than the rows is #531's leak.
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = notFoundListContract.resolve(query, dateContext);
  const predicate: Prisma.NotFoundPathWhereInput = {
    ...where,
    dismissedAt: query.dismissed ? { not: null } : null,
    // Lower-cased because the stored path is: a search typed in the case the
    // operator saw in their own logs should still find the row.
    ...(query.search ? { path: { contains: query.search.toLowerCase() } } : {}),
  };

  const [rows, total] = await prisma.$transaction([
    prisma.notFoundPath.findMany({ where: predicate, orderBy, skip: page.skip, take: page.take }),
    prisma.notFoundPath.count({ where: predicate }),
  ]);

  return { notFoundPaths: rows, ...pageMeta(total, page) };
}

export async function getNotFoundPath(id: string) {
  const row = await prisma.notFoundPath.findUnique({ where: { id } });
  if (!row) throw new NotFoundError({ messageKey: "links.not_found_path_missing" });
  return row;
}

/** Take a path out of the queue. Audited: it is a decision, not a filter. */
export async function dismissNotFoundPath(actor: NotFoundActor, id: string) {
  const row = await getNotFoundPath(id);
  const updated = await prisma.notFoundPath.update({
    where: { id: row.id },
    data: { dismissedAt: new Date(), dismissedAtHitCount: row.hitCount },
  });
  await recordAudit({
    actorId: actor.id,
    action: AuditAction.NotFoundDismiss,
    targetType: AuditTargetType.NotFoundPath,
    targetId: row.id,
    metadata: { path: row.path, hitCount: row.hitCount },
  });
  return updated;
}

/** Put a dismissed path back in the queue. */
export async function restoreNotFoundPath(actor: NotFoundActor, id: string) {
  const row = await getNotFoundPath(id);
  const updated = await prisma.notFoundPath.update({
    where: { id: row.id },
    data: { dismissedAt: null, dismissedAtHitCount: null },
  });
  await recordAudit({
    actorId: actor.id,
    action: AuditAction.NotFoundRestore,
    targetType: AuditTargetType.NotFoundPath,
    targetId: row.id,
    metadata: { path: row.path },
  });
  return updated;
}
