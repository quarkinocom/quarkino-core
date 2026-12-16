import {
  auditFeed,
  notificationFailures,
} from "../../../repositories/dashboard/dashboard-ops.repository.js";
import { getReadiness } from "../../health/readiness.js";
import { spendThisMonth } from "../../automation/usage.service.js";
import { totalConnections } from "../../realtime/overview.js";
import { defineDashboardWidget } from "./define.js";
import type { DashboardWidgetDefinition } from "./types.js";

const AUDIT_LIMIT = 12;

/**
 * System / Ops widgets (M19 T19.6) — "is everything healthy / what happened".
 * `system.readiness` reuses the M9 probe (no duplicate health logic); the audit
 * feed exposes only non-sensitive ids/flags.
 */
export const systemWidgets: DashboardWidgetDefinition[] = [
  defineDashboardWidget({
    key: "system.readiness",
    title: "System readiness",
    description: "Live database + Redis health (the M9 readiness probe).",
    icon: "activity",
    category: "system",
    capability: "settings:manage",
    kind: "status",
    sizes: ["S", "M"],
    configurable: false,
    cacheTtlSeconds: 15,
    resolve: async () => {
      const r = await getReadiness();
      return {
        kind: "status",
        state: r.ok ? "ok" : "down",
        checks: [
          { name: "Database", state: r.db ? "ok" : "down" },
          { name: "Redis", state: r.redis ? "ok" : "down" },
        ],
      };
    },
  }),

  defineDashboardWidget({
    key: "system.notification_failures",
    title: "Notification failures",
    description: "Failed (dead-letter) deliveries over the range.",
    icon: "alert-triangle",
    category: "system",
    capability: "notifications:manage",
    kind: "stat",
    sizes: ["S", "M"],
    configurable: false,
    cacheTtlSeconds: 120,
    resolve: async (ctx) => {
      const value = await notificationFailures(ctx.range.since, ctx.range.until);
      return { kind: "stat", value };
    },
  }),

  /**
   * What the instance has spent with an external model vendor this month
   * (M45 T45.3d AC6).
   *
   * A widget rather than a report, and it exists because the owner chose
   * accounting and alerting over a hard spend ceiling (D45.4). With no ceiling,
   * the figure has to be somewhere an operator sees without going to look for
   * it — an alert tells you once that a threshold was crossed, and this tells
   * you where you are the rest of the month.
   *
   * It reads the LEDGER, not a running total kept beside it: a second copy of
   * a figure is a second copy that can disagree with the first.
   */
  defineDashboardWidget({
    key: "system.model_spend",
    title: "Model spend this month",
    description:
      "What this instance has spent with its external model provider so far this calendar month.",
    icon: "credit-card",
    category: "system",
    capability: "settings:manage",
    kind: "stat",
    sizes: ["S", "M"],
    configurable: false,
    cacheTtlSeconds: 300,
    resolve: async () => ({ kind: "stat", value: await spendThisMonth() }),
  }),

  /**
   * How many live connections the instance holds (M81 T81.4), over every API
   * process that reported in the last thirty seconds. The figure an operator
   * wants without going to look; `GET /admin/realtime` is where it is taken
   * apart. Cached for as long as a process's report is between two writes.
   */
  defineDashboardWidget({
    key: "kernel.realtime",
    title: "Live connections",
    description: "Open real-time connections (event streams and sockets) across the instance.",
    icon: "radio",
    category: "system",
    capability: "realtime:view",
    kind: "stat",
    sizes: ["S", "M"],
    configurable: false,
    cacheTtlSeconds: 10,
    resolve: async () => ({ kind: "stat", value: await totalConnections() }),
  }),

  defineDashboardWidget({
    key: "activity.audit_feed",
    title: "Recent activity",
    description: "The most recent admin actions from the audit log.",
    icon: "list",
    category: "activity",
    capability: "audit:read",
    kind: "feed",
    sizes: ["M", "L"],
    configurable: false,
    cacheTtlSeconds: 30,
    resolve: async () => {
      const rows = await auditFeed(AUDIT_LIMIT);
      return {
        kind: "feed",
        events: rows.map((r) => ({
          at: r.at.toISOString(),
          actor: r.actorId ?? "system",
          action: r.action,
          target: r.targetId ? `${r.targetType}:${r.targetId}` : r.targetType,
        })),
      };
    },
  }),
];
