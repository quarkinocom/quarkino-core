import {
  loadCampaignCardinality,
  loadCampaignClicks,
} from "../../../repositories/reports/link-report.repository.js";
import {
  CAMPAIGN_NONE,
  CAMPAIGN_OVERFLOW,
  MAX_CAMPAIGNS_PER_LINK_DAY,
} from "../../seo/short-link-campaign.js";
import { defineReport } from "../define.js";
import { QUEUE_PRIORITY } from "../report-jobs.js";
import type { ReportDefinition, ReportRow } from "../types.js";

/**
 * Short-link campaign attribution (M65 T65.3, #499).
 *
 * ## Why this is a report definition and not an endpoint
 *
 * T65.3 AC 7, and it is the cheap half of the task. M43 built a report engine
 * whose whole promise is that adding a report is a definition and one line in
 * the registry — never a route, a controller, a response schema, a permission
 * check, a cache strategy or an export path. A bespoke
 * `GET /admin/links/short-links/campaigns` would have been all six again, and
 * every one of them would have been a second implementation of something that
 * already works.
 *
 * ## What the numbers ARE, said in the report rather than assumed
 *
 * Every figure here is a sum over `short_link_click_days`, whose rows are one
 * link, one UTC day, one campaign. There is no per-click record anywhere in
 * this feature, so there are questions this report structurally cannot answer —
 * how many PEOPLE, from where, on what — and that is the design (#499: "it
 * stays aggregate"), not a gap to be filled later.
 *
 * The two declared buckets are published in `meta` rather than left to be
 * inferred from a blank cell:
 *
 * - **no campaign** is the empty string, and it is the honest majority of most
 *   links' traffic — a link shared in a message has no `utm_campaign`;
 * - **`(other)`** is everything past the cardinality cap, and a link appearing
 *   there is a finding rather than a footnote: its campaign parameter is being
 *   varied faster than a campaign set changes.
 */

/**
 * Fifteen minutes for the open period.
 *
 * The counter itself is buffered and flushed every thirty seconds, so a shorter
 * TTL would buy precision the underlying data does not have. A closed period is
 * held by `CLOSED_PERIOD_TTL` and needs no invalidation hook: a day's rows stop
 * changing when the day ends.
 */
const CAMPAIGN_TTL = 60 * 15;

const shortLinkCampaigns: ReportDefinition = defineReport({
  key: "links.short_link_campaigns",
  label: "Short-link campaigns",
  labelKey: "content_report.links_short_link_campaigns.label",
  description:
    "Clicks per short link per campaign, summed from the daily counters. Two buckets are " +
    "declared rather than blank: an empty campaign means the link was followed with no " +
    "campaign at all — the ordinary case for a link shared in a message — and " +
    "“(other)” is everything past the per-day cardinality cap.\n\n" +
    "The measurement is aggregate by construction. There is no per-click record behind these " +
    "figures and there is no table that could hold one, so questions about who clicked, from " +
    "where, or on what cannot be asked of this report — by design, not by omission.\n\n" +
    "Days are midnight UTC, matching the counter, so a series does not shift when somebody " +
    "changes a timezone setting.",
  descriptionKey: "content_report.links_short_link_campaigns.description",
  category: "operations",
  permission: "links.report",
  filterSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      key: {
        type: "string",
        label: "Short link",
        labelKey: "content_report.filter.short_link.label",
        description: "Only this short link, by its code.",
        descriptionKey: "content_report.filter.short_link.description",
      },
      campaign: {
        type: "string",
        label: "Campaign",
        labelKey: "content_report.filter.campaign.label",
        description:
          "Only this campaign. An empty value means the clicks that came with no campaign.",
        descriptionKey: "content_report.filter.campaign.description",
      },
      limit: {
        type: "integer",
        minimum: 1,
        maximum: 1000,
        default: 200,
        label: "Number of rows",
        labelKey: "content_report.filter.limit.label",
        description: "The most rows the report shows.",
        descriptionKey: "content_report.filter.limit.description",
      },
    },
  },
  defaultRangeDays: 30,
  granularities: ["day", "month", "quarter", "year"],
  cachePolicy: { dataset: "inventory", openPeriodTtlSeconds: CAMPAIGN_TTL },
  // #1006 — a link belongs to an organisation now, so its clicks do. This was
  // `unscoped` on the reason that the model had no organisation column, and
  // that made the report the one surface where a tenant still read another
  // tenant's campaign keys and how often they were followed.
  scope: {
    kind: "scoped",
    permission: "links.report",
    ownerNote:
      "The clicks belong to a LINK, and a link's `createdById` is null for every one a content " +
      "type minted, so it cannot stand for the operator who may read them. The organisation " +
      "narrowing applies through the link; an :own grant is refused rather than widened.",
  },
  queuePriority: QUEUE_PRIORITY.Merchandising,
  columns: [
    { key: "key", label: "Short link", labelKey: "content_report.field.short_link", type: "text" },
    { key: "campaign", label: "Campaign", labelKey: "content_report.field.campaign", type: "text" },
    { key: "clicks", label: "Clicks", labelKey: "content_report.field.clicks", type: "integer" },
    {
      key: "firstDay",
      label: "First day",
      labelKey: "content_report.field.first_day",
      type: "date",
    },
    { key: "lastDay", label: "Last day", labelKey: "content_report.field.last_day", type: "date" },
  ],
  async run(ctx) {
    const rows = await loadCampaignClicks({
      from: ctx.window.from,
      to: ctx.window.to,
      key: ctx.filters.key as string | undefined,
      campaign: ctx.filters.campaign as string | undefined,
      limit: (ctx.filters.limit as number | undefined) ?? 200,
      scope: ctx.scopeInput,
    });

    const cardinality = await loadCampaignCardinality({
      from: ctx.window.from,
      to: ctx.window.to,
      overflowBucket: CAMPAIGN_OVERFLOW,
      scope: ctx.scopeInput,
    });

    const reportRows: ReportRow[] = rows.map((row) => ({
      key: row.key,
      campaign: row.campaign,
      clicks: row.clicks,
      firstDay: row.firstDay,
      lastDay: row.lastDay,
    }));

    const attributed = rows
      .filter((row) => row.campaign !== CAMPAIGN_NONE)
      .reduce((sum, row) => sum + row.clicks, 0);
    const total = rows.reduce((sum, row) => sum + row.clicks, 0);

    return {
      rows: reportRows,
      meta: {
        totalClicks: total,
        attributedClicks: attributed,
        noCampaignBucket: CAMPAIGN_NONE,
        overflowBucket: CAMPAIGN_OVERFLOW,
        campaignsPerLinkPerDayCap: MAX_CAMPAIGNS_PER_LINK_DAY,
        distinctCampaigns: cardinality.campaigns,
        linksInOverflow: cardinality.linksInOverflow,
        ...(cardinality.linksInOverflow > 0
          ? {
              overflowNote:
                "A link counting into “(other)” is varying its campaign parameter " +
                "faster than a campaign set changes — a hostile caller or a broken " +
                "integration. The clicks are still counted; what is lost is which campaign " +
                "they belonged to.",
            }
          : {}),
        aggregateNote:
          "Summed from one row per link per UTC day per campaign. No per-click record exists, " +
          "so this cannot be broken down by person, address or device.",
      },
    };
  },
});

export const linksReports: ReportDefinition[] = [shortLinkCampaigns];
