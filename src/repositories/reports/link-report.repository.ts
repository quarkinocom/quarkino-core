import { prisma } from "../../database/prisma.js";
import { whereForOrg } from "../../services/authz/scope.js";
import type { ReportScopeInput } from "../../services/reports/types.js";

/**
 * The read side of the short-link campaign report (M65 T65.3, #499).
 *
 * One query over `short_link_click_days`, which is the whole point of the
 * design: the campaign is a DIMENSION on a daily counter, so the report is a
 * group-by over a table that already holds every number it needs. There is no
 * per-click table to scan, because there is no per-click table.
 *
 * ## Narrowed through the link (#1006)
 *
 * A day's clicks reach their organisation through the link they count —
 * `ShortLinkClickDay` is `scoped("ShortLink")` — so every read here filters on
 * `shortLink`, with the reach the caller's `links.report` grant resolved. Until
 * #1006 the model had no organisation column and this report read the whole
 * instance: every tenant's campaign keys, and how often each was followed.
 */

export interface CampaignClickRow {
  shortLinkId: string;
  key: string;
  campaign: string;
  clicks: number;
  /** The first and last day inside the window that carried a click. */
  firstDay: string;
  lastDay: string;
}

/**
 * Clicks per link per campaign, over a window.
 *
 * The window is applied to the DAY column, which is the grain the rows are
 * stored at — so the report's totals and the counter's rows cannot disagree
 * about which clicks belong to a period.
 */
export async function loadCampaignClicks(params: {
  from: Date;
  to: Date;
  key?: string;
  campaign?: string;
  limit: number;
  scope: ReportScopeInput;
}): Promise<CampaignClickRow[]> {
  const rows = await prisma.shortLinkClickDay.groupBy({
    by: ["shortLinkId", "campaign"],
    where: {
      day: { gte: startOfDay(params.from), lte: startOfDay(params.to) },
      ...(params.campaign !== undefined ? { campaign: params.campaign } : {}),
      // One relation filter carrying both conditions. Two spreads naming
      // `shortLink` would let the key filter overwrite the narrowing.
      shortLink: {
        ...whereForOrg(params.scope.orgScope, params.scope.organizationId),
        ...(params.key ? { key: params.key } : {}),
      },
    },
    _sum: { count: true },
    _min: { day: true },
    _max: { day: true },
    orderBy: { _sum: { count: "desc" } },
    take: params.limit,
  });

  // One extra read for the keys, rather than a row-per-link join: the group-by
  // is already bounded by `limit`, so this is bounded by the same number.
  const links = await prisma.shortLink.findMany({
    where: {
      id: { in: rows.map((row) => row.shortLinkId) },
      ...whereForOrg(params.scope.orgScope, params.scope.organizationId),
    },
    select: { id: true, key: true },
  });
  const keyById = new Map(links.map((link) => [link.id, link.key]));

  return rows.map((row) => ({
    shortLinkId: row.shortLinkId,
    // A link deleted between the count and the report leaves its rows behind
    // for one cascade-less moment; naming it as unknown beats dropping the
    // clicks out of the totals.
    key: keyById.get(row.shortLinkId) ?? "",
    campaign: row.campaign,
    clicks: row._sum.count ?? 0,
    firstDay: dayString(row._min.day),
    lastDay: dayString(row._max.day),
  }));
}

/**
 * How many distinct campaigns the window holds, and how many links reached the
 * overflow bucket.
 *
 * The second number is the one worth publishing: a link counting into
 * `(other)` is a link whose campaign parameter is being varied faster than a
 * campaign set changes, which is either a hostile caller or a broken
 * integration — and either way an operator should be told rather than left to
 * notice a bucket in the table.
 */
export async function loadCampaignCardinality(params: {
  from: Date;
  to: Date;
  overflowBucket: string;
  scope: ReportScopeInput;
}): Promise<{ campaigns: number; linksInOverflow: number }> {
  const where = {
    day: { gte: startOfDay(params.from), lte: startOfDay(params.to) },
    shortLink: whereForOrg(params.scope.orgScope, params.scope.organizationId),
  };

  const [distinct, overflow] = await Promise.all([
    prisma.shortLinkClickDay.groupBy({ by: ["campaign"], where }),
    prisma.shortLinkClickDay.groupBy({
      by: ["shortLinkId"],
      where: { ...where, campaign: params.overflowBucket },
    }),
  ]);

  return { campaigns: distinct.length, linksInOverflow: overflow.length };
}

/** Midnight UTC, matching what the counter writes — see `ShortLinkClickDay.day`. */
function startOfDay(at: Date): Date {
  return new Date(`${at.toISOString().slice(0, 10)}T00:00:00.000Z`);
}

function dayString(at: Date | null): string {
  return at ? at.toISOString().slice(0, 10) : "";
}
