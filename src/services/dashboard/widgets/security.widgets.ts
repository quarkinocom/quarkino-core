import {
  countFailedLogins,
  countLockouts,
  failedLoginsPerDay,
} from "../../../repositories/dashboard/dashboard-security.repository.js";
import { buildDaySeries, changeFrom, previousRange } from "../range.js";
import { defineDashboardWidget } from "./define.js";
import { againstPrevious } from "./labels.js";
import type { DashboardWidgetDefinition } from "./types.js";

/**
 * Security dashboard widgets (M20 T20.14) reading the login-attempt log. Both are
 * gated by `audit:read` (SUPER_ADMIN) — the same capability that guards the
 * org-wide security log — so the M19 catalog filter hides them from lower roles.
 */
export const securityWidgets: DashboardWidgetDefinition[] = [
  defineDashboardWidget({
    key: "security.failed_logins",
    title: "Failed logins",
    titleKey: "dashboard_widget.security_failed_logins.title",
    description: "Failed sign-in attempts over the range, with a per-day trend and delta.",
    descriptionKey: "dashboard_widget.security_failed_logins.description",
    icon: "shield-alert",
    category: "security",
    capability: "audit:read",
    answersFor: { kind: "instance", permission: "security.list" },
    kind: "stat",
    sizes: ["M", "L"],
    configurable: false,
    cacheTtlSeconds: 60,
    resolve: async (ctx) => {
      const prev = previousRange(ctx.range);
      const [current, previous, perDay] = await Promise.all([
        countFailedLogins(ctx.range.since, ctx.range.until),
        countFailedLogins(prev.since, prev.until),
        failedLoginsPerDay(ctx.range.since, ctx.range.until, ctx.range.timeZone),
      ]);
      const series = buildDaySeries(perDay, ctx.range);
      return {
        kind: "stat",
        value: current,
        ...changeFrom(current, previous),
        ...againstPrevious(ctx.range),
        spark: series.map((p) => p.v),
      };
    },
  }),

  defineDashboardWidget({
    key: "security.lockouts",
    title: "Account lockouts",
    titleKey: "dashboard_widget.security_lockouts.title",
    description: "Soft account lockouts triggered over the selected range.",
    descriptionKey: "dashboard_widget.security_lockouts.description",
    icon: "lock",
    category: "security",
    capability: "audit:read",
    answersFor: { kind: "instance", permission: "security.list" },
    kind: "stat",
    sizes: ["S", "M"],
    configurable: false,
    cacheTtlSeconds: 60,
    resolve: async (ctx) => {
      const prev = previousRange(ctx.range);
      const [current, previous] = await Promise.all([
        countLockouts(ctx.range.since, ctx.range.until),
        countLockouts(prev.since, prev.until),
      ]);
      return {
        kind: "stat",
        value: current,
        ...changeFrom(current, previous),
        ...againstPrevious(ctx.range),
      };
    },
  }),
];
