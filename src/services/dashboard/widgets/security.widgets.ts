import {
  countFailedLogins,
  countLockouts,
  failedLoginsPerDay,
} from "../../../repositories/dashboard/dashboard-security.repository.js";
import { buildDaySeries, previousRange } from "../range.js";
import { defineDashboardWidget } from "./define.js";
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
    description: "Failed sign-in attempts over the range, with a per-day trend and delta.",
    icon: "shield-alert",
    category: "security",
    capability: "audit:read",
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
        delta: current - previous,
        deltaLabel: `vs previous ${ctx.range.days}d`,
        spark: series.map((p) => p.v),
      };
    },
  }),

  defineDashboardWidget({
    key: "security.lockouts",
    title: "Account lockouts",
    description: "Soft account lockouts triggered over the selected range.",
    icon: "lock",
    category: "security",
    capability: "audit:read",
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
        delta: current - previous,
        deltaLabel: `vs previous ${ctx.range.days}d`,
      };
    },
  }),
];
