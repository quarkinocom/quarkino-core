import {
  auditFeed,
  operatorIdsAmong,
  notificationFailures,
} from "../../../repositories/dashboard/dashboard-ops.repository.js";
import { resolveAdminActors } from "../../actor/actor.js";
import { speaksForTheInstance } from "../../authz/org-reach.js";
import { measureReadiness } from "../../health/readiness.js";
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
    titleKey: "dashboard_widget.system_readiness.title",
    description: "Live database + Redis health (the M9 readiness probe).",
    descriptionKey: "dashboard_widget.system_readiness.description",
    icon: "activity",
    category: "system",
    capability: "settings:manage",
    answersFor: { kind: "instance", permission: "settings.list" },
    kind: "status",
    sizes: ["S", "M"],
    configurable: false,
    cacheTtlSeconds: 15,
    resolve: async () => {
      const r = await measureReadiness();
      return {
        kind: "status",
        state: r.ok ? "ok" : "down",
        checks: [
          {
            name: "Database",
            label: "Database",
            labelKey: "dashboard_widget.system_readiness.check.database",
            state: r.db ? "ok" : "down",
            latencyMs: r.latencyMs.db,
          },
          {
            name: "Redis",
            label: "Redis",
            labelKey: null, // A product's name, the same in every language.
            state: r.redis ? "ok" : "down",
            latencyMs: r.latencyMs.redis,
          },
        ],
      };
    },
  }),

  defineDashboardWidget({
    key: "system.notification_failures",
    title: "Notification failures",
    titleKey: "dashboard_widget.system_notification_failures.title",
    description: "Failed (dead-letter) deliveries over the range.",
    descriptionKey: "dashboard_widget.system_notification_failures.description",
    icon: "alert-triangle",
    category: "system",
    capability: "notifications:manage",
    answersFor: { kind: "instance", permission: "notifications.list" },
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
    titleKey: "dashboard_widget.system_model_spend.title",
    description:
      "What this instance has spent with its external model provider so far this calendar month.",
    descriptionKey: "dashboard_widget.system_model_spend.description",
    icon: "credit-card",
    category: "system",
    capability: "settings:manage",
    answersFor: { kind: "instance", permission: "settings.list" },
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
    titleKey: "dashboard_widget.kernel_realtime.title",
    description: "Open real-time connections (event streams and sockets) across the instance.",
    descriptionKey: "dashboard_widget.kernel_realtime.description",
    icon: "radio",
    category: "system",
    capability: "realtime:view",
    answersFor: { kind: "instance", permission: "realtime.view" },
    kind: "stat",
    sizes: ["S", "M"],
    configurable: false,
    cacheTtlSeconds: 10,
    resolve: async () => ({ kind: "stat", value: await totalConnections() }),
  }),

  defineDashboardWidget({
    key: "activity.audit_feed",
    title: "Recent activity",
    titleKey: "dashboard_widget.activity_audit_feed.title",
    description: "The most recent admin actions from the audit log.",
    descriptionKey: "dashboard_widget.activity_audit_feed.description",
    icon: "list",
    category: "activity",
    capability: "audit:read",
    answersFor: { kind: "audit", permission: "audit.list" },
    kind: "feed",
    sizes: ["M", "L"],
    configurable: false,
    cacheTtlSeconds: 30,
    resolve: async ({ reach }) => {
      const rows = await auditFeed(AUDIT_LIMIT, reach);
      // Operators are named to whoever reads the log. A customer is not: that
      // asks for the right to read customers, which `audit:read` is not.
      const operators = await operatorIdsAmong(
        rows.flatMap((r) => (r.targetType === "user" && r.targetId ? [r.targetId] : [])),
      );
      const names = await resolveAdminActors([...rows.map((r) => r.actorId), ...operators], {
        // The widget's own reach: the answer is cached under it, not under who asked first.
        organizationId: reach.organizationId,
        opensAccounts: speaksForTheInstance(reach),
      });
      const nameOf = (id: string | null) => {
        const known = id ? names.get(id) : undefined;
        return known && !known.deleted ? known.displayName : null;
      };
      return {
        kind: "feed",
        events: rows.map((r) => ({
          at: r.at.toISOString(),
          actor: r.actorId ?? "system",
          actorName: nameOf(r.actorId),
          action: r.action,
          target: r.targetId ? `${r.targetType}:${r.targetId}` : r.targetType,
          targetName: r.targetType === "user" ? nameOf(r.targetId) : null,
        })),
      };
    },
  }),
];
