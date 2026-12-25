import {
  contentByStatus,
  recentPublished,
} from "../../../repositories/dashboard/dashboard-ops.repository.js";
import { defineDashboardWidget } from "./define.js";
import type { DashboardWidgetDefinition } from "./types.js";

const RECENT_LIMIT = 8;

/**
 * Content widgets (M19 T19.6) — the editorial overview. Both require
 * `content:manage`. "Scheduled" is derived from a future scheduledPublishAt
 * (there is no SCHEDULED status).
 */
export const contentWidgets: DashboardWidgetDefinition[] = [
  defineDashboardWidget({
    key: "content.by_status",
    title: "Content by status",
    titleKey: "content_widget.content_by_status.title",
    description: "Draft, published, scheduled, and archived entry counts.",
    descriptionKey: "content_widget.content_by_status.description",
    icon: "file-text",
    category: "content",
    capability: "content:manage",
    answersFor: { kind: "organization" },
    kind: "list",
    sizes: ["S", "M"],
    configurable: false,
    cacheTtlSeconds: 120,
    resolve: async (ctx) => {
      const c = await contentByStatus(ctx.now, ctx.admin.organizationId);
      return {
        kind: "list",
        items: [
          {
            label: "Draft",
            labelKey: "content_widget.content_by_status.item.draft",
            value: c.draft,
          },
          {
            label: "Published",
            labelKey: "content_widget.content_by_status.item.published",
            value: c.published,
          },
          {
            label: "Scheduled",
            labelKey: "content_widget.content_by_status.item.scheduled",
            value: c.scheduled,
          },
          {
            label: "Archived",
            labelKey: "content_widget.content_by_status.item.archived",
            value: c.archived,
          },
        ],
      };
    },
  }),

  defineDashboardWidget({
    key: "content.recent_published",
    title: "Recently published",
    titleKey: "content_widget.content_recent_published.title",
    description: "The most recently published entries.",
    descriptionKey: "content_widget.content_recent_published.description",
    icon: "check-circle",
    category: "content",
    capability: "content:manage",
    answersFor: { kind: "organization" },
    kind: "list",
    sizes: ["M", "L"],
    configurable: false,
    cacheTtlSeconds: 120,
    resolve: async (ctx) => {
      const rows = await recentPublished(RECENT_LIMIT, ctx.admin.organizationId);
      return {
        kind: "list",
        items: rows.map((r) => ({
          title: r.title,
          type: r.type,
          publishedAt: r.publishedAt ? r.publishedAt.toISOString() : null,
        })),
      };
    },
  }),
];
