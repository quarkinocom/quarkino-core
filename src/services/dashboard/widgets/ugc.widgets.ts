import {
  countPendingUgc,
  listRecentUgc,
  listTopReportedUgc,
} from "../../../repositories/ugc/ugc-post.repository.js";
import { defineDashboardWidget } from "./define.js";
import type { DashboardWidgetDefinition } from "./types.js";

const RECENT_LIMIT = 8;

/**
 * UGC moderation widgets (M24 T24.6), all behind `ugc:manage` — an admin without
 * the capability never sees them (catalog filter) nor can resolve them (compose
 * skip). Same three-point enforcement every widget uses.
 */
export const ugcWidgets: DashboardWidgetDefinition[] = [
  defineDashboardWidget({
    key: "ugc.pending",
    title: "Awaiting moderation",
    titleKey: "engagement_widget.ugc_pending.title",
    description: "Reviews & comments pending approve / reject.",
    descriptionKey: "engagement_widget.ugc_pending.description",
    icon: "message-square",
    category: "ugc",
    capability: "ugc:manage",
    answersFor: { kind: "organization" },
    kind: "stat",
    sizes: ["S", "M"],
    configurable: false,
    cacheTtlSeconds: 60,
    resolve: async ({ admin }) => ({
      kind: "stat",
      value: await countPendingUgc(admin.organizationId),
    }),
  }),

  defineDashboardWidget({
    key: "ugc.recent",
    title: "Recent UGC",
    titleKey: "engagement_widget.ugc_recent.title",
    description: "The most recent reviews & comments, with status.",
    descriptionKey: "engagement_widget.ugc_recent.description",
    icon: "list",
    category: "ugc",
    capability: "ugc:manage",
    answersFor: { kind: "organization" },
    kind: "list",
    sizes: ["M", "L"],
    configurable: false,
    cacheTtlSeconds: 60,
    resolve: async ({ admin }) => {
      const rows = await listRecentUgc(RECENT_LIMIT, admin.organizationId);
      return {
        kind: "list",
        items: rows.map((r) => ({
          kind: r.kind,
          status: r.status,
          entry: r.entry?.title ?? null,
          snippet: r.bodySource.slice(0, 60),
          createdAt: r.createdAt.toISOString(),
        })),
      };
    },
  }),

  defineDashboardWidget({
    key: "ugc.top_reported",
    title: "Most reported",
    titleKey: "engagement_widget.ugc_top_reported.title",
    description: "Approved posts carrying the most community reports.",
    descriptionKey: "engagement_widget.ugc_top_reported.description",
    icon: "flag",
    category: "ugc",
    capability: "ugc:manage",
    answersFor: { kind: "organization" },
    kind: "list",
    sizes: ["M", "L"],
    configurable: false,
    cacheTtlSeconds: 60,
    resolve: async ({ admin }) => {
      const rows = await listTopReportedUgc(RECENT_LIMIT, admin.organizationId);
      return {
        kind: "list",
        items: rows.map((r) => ({
          kind: r.kind,
          reports: r.reportCount,
          entry: r.entry?.title ?? null,
          snippet: r.bodySource.slice(0, 60),
        })),
      };
    },
  }),
];
