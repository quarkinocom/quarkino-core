import { prisma } from "../../database/prisma.js";
import { logger } from "../../lib/logger.js";
import { scheduleLinkCheck } from "../../lib/queue/queues.js";
import { isPolicyRefusal, OutboundRefusedError, safeFetch } from "../../lib/http/safe-fetch.js";
import { pageMeta, resolvePage } from "../../utils/pagination.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { linkCheckResultListContract } from "../../models/seo/link-check.schemas.js";
import { NotFoundError } from "../../utils/app-error.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import { whereForOrg, type OrgScope } from "../authz/scope.js";
import { organizationById } from "../settings/setting-resolution.js";
import { getStorefrontUrl } from "../settings/storefront-url.js";
import { extractExternalUrls, isOwnStorefront } from "./link-extraction.js";
import { listDateContext } from "../settings/report-settings.js";

/**
 * The smallest checker that can use `safeFetch` honestly (M65 T65.5, #503).
 *
 * ## What this deliberately is not (D65.5)
 *
 * An operator asks; it runs once on the queue; it reports. There is **no
 * scheduler, no retry budget, no per-host limiter and no classification
 * taxonomy** — and those are listed in the merge request as **deferred, not
 * missing**, because a checker that quietly acquired a scheduler would also
 * acquire a crawler's obligations: `robots.txt`, backoff, a crawl-delay, and an
 * answer for the first site administrator who writes to ask what this is.
 *
 * ## Four outcomes, and the third is the point
 *
 * `REACHABLE` · `BROKEN` · **`REFUSED`** · `INTERNAL`.
 *
 * 🔴 A link the boundary declined to follow is **not** broken (AC 11). Telling
 * an operator that an editor's link is dead, when what actually happened is
 * that this server refused to connect to a private address, sends them to fix a
 * link that is fine — and hides the far more interesting fact that a page on
 * this site points at something on the internal network.
 */

/** Between requests, always. See `checkOneRun`. */
export const REQUEST_DELAY_MS = 500;

/** How many entries one run reads. A bound, not a page size — see below. */
export const MAX_ENTRIES_PER_RUN = 500;

export type LinkCheckOutcome = "REACHABLE" | "BROKEN" | "REFUSED" | "INTERNAL";

export interface LinkCheckContext {
  organizationId: string;
  orgScope: OrgScope;
  userId?: string | null;
}

/** Injected by the tests so the delay is asserted rather than waited out. */
export interface LinkCheckDeps {
  fetch?: typeof safeFetch;
  sleep?: (ms: number) => Promise<void>;
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Record the operator's request and hand the work to the queue.
 *
 * The run row exists before the job does, so an operator who triggers a check
 * and immediately reloads sees a `PENDING` run rather than nothing — and so a
 * job that never runs leaves evidence of having been asked for.
 */
export async function startLinkCheck(context: LinkCheckContext): Promise<{ id: string }> {
  // A run whose worker went away would otherwise stay RUNNING for ever (F-405);
  // asking for a new one is the natural moment to close what stopped.
  await sweepStaleLinkChecks();
  const run = await prisma.linkCheckRun.create({
    data: {
      organizationId: context.organizationId,
      requestedById: context.userId ?? null,
      status: "PENDING",
    },
    select: { id: true },
  });

  await recordAudit({
    actorId: context.userId ?? null,
    action: AuditAction.LinkCheckStart,
    targetType: AuditTargetType.LinkCheckRun,
    targetId: run.id,
    metadata: { organizationId: context.organizationId },
  });

  await scheduleLinkCheck(run.id);
  return run;
}

/** How long a run may stay RUNNING before the sweep calls it stalled (F-405). */
export const STALE_RUN_AFTER_MS = 2 * 60 * 60 * 1000;

/**
 * Close the runs whose worker stopped (F-405).
 *
 * A worker that is killed mid-run leaves the row `RUNNING`, and the claim in
 * `checkOneRun` (PENDING only) means nothing would ever pick it up again, so
 * the operator's screen would show a check in progress for ever. A run past the
 * limit is marked FAILED with a reason and logged; the operator asks again.
 */
export async function sweepStaleLinkChecks(now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - STALE_RUN_AFTER_MS);
  const closed = await prisma.linkCheckRun.updateMany({
    where: { status: "RUNNING", startedAt: { lt: cutoff } },
    data: { status: "FAILED", finishedAt: now, failureReason: "link_check.stalled" },
  });
  if (closed.count > 0) logger.warn({ count: closed.count }, "link check runs closed as stalled");
  return closed.count;
}

/**
 * Run one check to completion.
 *
 * 🔴 **Sequential, with a fixed delay between every request** (AC 8). Not a
 * per-host limiter — that is deferred — but the property that matters is the
 * one a site administrator observes: two hundred links to one domain arriving
 * as two hundred simultaneous connections is indistinguishable from an attack,
 * and the fix that costs nothing is to not do that. One request at a time, half
 * a second apart, is slower than this needs to be and is the correct default
 * for a job nobody is waiting on.
 */
export async function checkOneRun(runId: string, deps: LinkCheckDeps = {}): Promise<void> {
  const fetcher = deps.fetch ?? safeFetch;
  const sleep = deps.sleep ?? realSleep;

  const run = await prisma.linkCheckRun.findUnique({
    where: { id: runId },
    select: { id: true, organizationId: true, status: true },
  });
  if (!run) throw new NotFoundError({ messageKey: "link_check.not_found" });

  // Claimed rather than announced (#1082): two workers handed one run both
  // passed the existence check and the whole crawl ran twice.
  const claimed = await prisma.linkCheckRun.updateMany({
    where: { id: runId, status: "PENDING" },
    data: { status: "RUNNING", startedAt: new Date() },
  });
  if (claimed.count === 0) return; // already running, or already finished

  // Through `organizationById` rather than a hand-built context: `isRoot` is a
  // fact about the id, and a job that decided it for itself would be the one
  // place that could get it wrong.
  const storefrontUrl = await getStorefrontUrl(organizationById(run.organizationId));

  try {
    const entries = await prisma.entry.findMany({
      where: { organizationId: run.organizationId, deletedAt: null },
      select: { id: true, data: true },
      orderBy: { updatedAt: "desc" },
      take: MAX_ENTRIES_PER_RUN,
    });

    const counts = { checked: 0, reachable: 0, broken: 0, refused: 0, internal: 0 };
    // One URL is checked ONCE per run even when six entries point at it. The
    // finding is about the URL; recording it per entry would multiply the
    // requests by however many editors happened to cite the same source.
    const seen = new Map<string, { outcome: LinkCheckOutcome; status?: number; reason?: string }>();
    let first = true;

    for (const entry of entries) {
      for (const url of extractExternalUrls(entry.data)) {
        let verdict = seen.get(url);
        if (!verdict) {
          if (isOwnStorefront(url, storefrontUrl)) {
            // AC 12: our own storefront is not somebody else's server, and a
            // run that "checked" it would be this instance fetching itself.
            verdict = { outcome: "INTERNAL" };
          } else {
            // The delay goes BEFORE every request but the first, so a run of
            // one link is not artificially slow and a run of two hundred is
            // paced from the very first pair.
            if (!first) await sleep(REQUEST_DELAY_MS);
            first = false;
            verdict = await checkOne(url, fetcher);
          }
          seen.set(url, verdict);
        }

        await prisma.linkCheckResult.create({
          data: {
            runId,
            entryId: entry.id,
            url,
            outcome: verdict.outcome,
            statusCode: verdict.status ?? null,
            reason: verdict.reason ?? null,
          },
        });

        counts.checked += 1;
        if (verdict.outcome === "REACHABLE") counts.reachable += 1;
        else if (verdict.outcome === "BROKEN") counts.broken += 1;
        else if (verdict.outcome === "REFUSED") counts.refused += 1;
        else counts.internal += 1;
      }
    }

    await prisma.linkCheckRun.update({
      where: { id: runId },
      data: {
        status: "COMPLETED",
        finishedAt: new Date(),
        checkedCount: counts.checked,
        reachableCount: counts.reachable,
        brokenCount: counts.broken,
        refusedCount: counts.refused,
        internalCount: counts.internal,
      },
    });
  } catch (error) {
    // The RUN failed — which is a different fact from a link failing, and is
    // why it lands in its own column rather than as a result row.
    const reason = error instanceof Error ? error.message : "unknown";
    logger.error({ runId, error: reason }, "link check run failed");
    await prisma.linkCheckRun.update({
      where: { id: runId },
      data: { status: "FAILED", finishedAt: new Date(), failureReason: reason },
    });
    throw error;
  }
}

/**
 * Ask one URL, and turn what comes back into one of the four outcomes.
 *
 * 🔒 AC 10: the STATUS is kept and the body is not. `safeFetch` counts bytes
 * and discards them, and nothing in this function has access to content it
 * could store even if somebody later wanted it to.
 */
async function checkOne(
  url: string,
  fetcher: typeof safeFetch,
): Promise<{ outcome: LinkCheckOutcome; status?: number; reason?: string }> {
  try {
    const result = await fetcher(url, { method: "GET" });
    // 4xx and 5xx are the target ANSWERING, and the answer is what "broken"
    // means here. 3xx never arrives — redirects are followed inside the
    // boundary — so a moved link reports as its destination's status.
    return {
      outcome: result.status >= 400 ? "BROKEN" : "REACHABLE",
      status: result.status,
    };
  } catch (error) {
    if (error instanceof OutboundRefusedError) {
      // 🔴 AC 11, and the same question the automation providers ask — so it is
      // asked in ONE place. `outbound.network_error` and `outbound.timeout` are
      // the boundary's words for "this did not answer", which IS broken; the
      // address and scheme refusals are policy, and are not.
      return {
        outcome: isPolicyRefusal(error) ? "REFUSED" : "BROKEN",
        reason: error.reason,
      };
    }
    throw error;
  }
}

/** One run and its counters. The findings are their own list — see below. */
export async function getLinkCheckRun(id: string, context: LinkCheckContext) {
  const run = await prisma.linkCheckRun.findFirst({
    where: { id, ...whereForOrg(context.orgScope, context.organizationId) },
  });
  if (!run) throw new NotFoundError({ messageKey: "link_check.not_found" });
  return run;
}

/**
 * What one run found, paginated and narrowable by outcome.
 *
 * 🔴 Its own list rather than a field on the run: a run reads up to
 * `MAX_ENTRIES_PER_RUN` entries contributing up to `MAX_URLS_PER_ENTRY` links
 * each, so this is a collection whose size is set by how much content the
 * instance has. The narrowing is `outcome`, because "show me the broken ones"
 * is the only reason anybody opens this screen — and `REFUSED` being a separate
 * value here is AC 11 reaching the operator's filter rather than stopping at
 * the database.
 */
export async function listLinkCheckResults(
  runId: string,
  context: LinkCheckContext,
  query: ListQueryInput & { outcome?: LinkCheckOutcome } = {},
) {
  // The run is read FIRST, scoped: a result list must not be a way to learn
  // that another organisation's run exists.
  await getLinkCheckRun(runId, context);

  // The querystring declares this contract's `sort`, `checkedFrom`/`checkedTo`
  // and id set beside `outcome`, so they are resolved here rather than accepted
  // and dropped (#1127). The default order is still outcome, then URL.
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where: listed, orderBy } = linkCheckResultListContract.resolve(query, dateContext);
  const resolved = resolvePage({ page: query.page, pageSize: query.pageSize ?? 50 });
  const where: Prisma.LinkCheckResultWhereInput = {
    AND: [listed, { runId, ...(query.outcome ? { outcome: query.outcome } : {}) }],
  };
  const [results, total] = await Promise.all([
    prisma.linkCheckResult.findMany({
      where,
      orderBy: orderBy,
      skip: resolved.skip,
      take: resolved.take,
      select: {
        id: true,
        url: true,
        outcome: true,
        statusCode: true,
        reason: true,
        entryId: true,
        checkedAt: true,
      },
    }),
    prisma.linkCheckResult.count({ where }),
  ]);
  return { results, ...pageMeta(total, resolved) };
}

/** The runs an operator has asked for, newest first. */
export async function listLinkCheckRuns(
  context: LinkCheckContext,
  query: { page?: number; pageSize?: number } = {},
) {
  const resolved = resolvePage(query);
  const where = whereForOrg(context.orgScope, context.organizationId);
  const [runs, total] = await Promise.all([
    prisma.linkCheckRun.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: resolved.skip,
      take: resolved.take,
    }),
    prisma.linkCheckRun.count({ where }),
  ]);
  return { runs, ...pageMeta(total, resolved) };
}
