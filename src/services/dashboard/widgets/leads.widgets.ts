import {
  leadCounts,
  recentLeads,
  submissionsPerDay,
} from "../../../repositories/dashboard/dashboard-commerce.repository.js";
import { buildDaySeries } from "../range.js";
import { defineDashboardWidget } from "./define.js";
import type { DashboardWidgetDefinition } from "./types.js";

const RECENT_LIMIT = 8;

/**
 * Leads & Forms widgets (M19 T19.5). All require `submissions:manage`. The lead
 * lists carry the submitter IP (already exposed in the leads inbox) but never
 * the full answer payload.
 */
export const leadsWidgets: DashboardWidgetDefinition[] = [
  defineDashboardWidget({
    key: "leads.unread",
    title: "Unread leads",
    titleKey: "engagement_widget.leads_unread.title",
    description: "Unread form submissions, with the count of NEW-status leads.",
    descriptionKey: "engagement_widget.leads_unread.description",
    icon: "inbox",
    category: "leads",
    capability: "submissions:manage",
    answersFor: { kind: "organization" },
    feature: "forms",
    kind: "stat",
    sizes: ["S", "M"],
    configurable: false,
    cacheTtlSeconds: 60,
    resolve: async (ctx) => {
      const { unread, newLeads } = await leadCounts(ctx.admin.organizationId);
      // Primary KPI is the unread count; the NEW-status count rides as a badge.
      return {
        kind: "stat",
        value: unread,
        delta: newLeads,
        deltaLabel: "new",
        deltaLabelKey: "engagement_widget.leads_unread.delta",
      };
    },
  }),

  defineDashboardWidget({
    key: "forms.submissions_timeseries",
    title: "Submissions trend",
    titleKey: "engagement_widget.forms_submissions_timeseries.title",
    description: "Form submissions per day over the range.",
    descriptionKey: "engagement_widget.forms_submissions_timeseries.description",
    icon: "trending-up",
    category: "leads",
    capability: "submissions:manage",
    answersFor: { kind: "organization" },
    feature: "forms",
    kind: "timeseries",
    sizes: ["M", "L", "XL"],
    configurable: false,
    cacheTtlSeconds: 300,
    resolve: async (ctx) => {
      const perDay = await submissionsPerDay(
        ctx.range.since,
        ctx.range.until,
        ctx.admin.organizationId,
        ctx.range.timeZone,
      );
      return { kind: "timeseries", groupBy: "day", series: buildDaySeries(perDay, ctx.range) };
    },
  }),

  defineDashboardWidget({
    key: "leads.recent",
    title: "Recent leads",
    titleKey: "engagement_widget.leads_recent.title",
    description: "The most recent form submissions, with status and IP.",
    descriptionKey: "engagement_widget.leads_recent.description",
    icon: "user-voice",
    category: "leads",
    capability: "submissions:manage",
    answersFor: { kind: "organization" },
    feature: "forms",
    kind: "list",
    sizes: ["M", "L"],
    configurable: false,
    cacheTtlSeconds: 60,
    resolve: async (ctx) => {
      const rows = await recentLeads(RECENT_LIMIT, ctx.admin.organizationId);
      return {
        kind: "list",
        items: rows.map((r) => ({
          form: r.form,
          status: r.status,
          ip: r.ipAddress,
          createdAt: r.createdAt.toISOString(),
        })),
      };
    },
  }),
];
