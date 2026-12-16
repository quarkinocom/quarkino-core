import {
  countSignups,
  countUsers,
  myAccountSummary,
  recentSignups,
  signupsPerDay,
  userTotals,
  type UserCountScope,
} from "../../../repositories/dashboard/dashboard-users.repository.js";
import { recentLoginAttempts } from "../../../repositories/dashboard/dashboard-security.repository.js";
import { buildDaySeries, previousRange } from "../range.js";
import { defineDashboardWidget } from "./define.js";
import type { DashboardWidgetDefinition } from "./types.js";

const RECENT_LIMIT = 8;
const SESSION_LIMIT = 5;

/**
 * Users & Security widgets (M19 T19.3) — the first real widget batch, proving
 * the resolver pattern end-to-end including the owner's "last login + IP" data
 * (read from the refresh-token rows a login mints). All but `security.my_account`
 * require `users:manage`; `my_account` is self-scoped (any admin sees only their own).
 */
export const usersWidgets: DashboardWidgetDefinition[] = [
  defineDashboardWidget({
    key: "users.signups",
    title: "New signups",
    description: "New customers over the selected range, with a per-day trend and delta.",
    icon: "user-plus",
    category: "users",
    capability: "users:manage",
    kind: "stat",
    sizes: ["M", "L"],
    configurable: false,
    cacheTtlSeconds: 300,
    resolve: async (ctx) => {
      const prev = previousRange(ctx.range);
      const [current, previous, perDay] = await Promise.all([
        countSignups(ctx.range.since, ctx.range.until),
        countSignups(prev.since, prev.until),
        signupsPerDay(ctx.range.since, ctx.range.until, ctx.range.timeZone),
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
    key: "users.count",
    title: "User count",
    description: "A single user count you can scope to admins, customers, or everyone.",
    icon: "hash",
    category: "users",
    capability: "users:manage",
    kind: "stat",
    sizes: ["S", "M"],
    configurable: true,
    configSchema: {
      type: "object",
      properties: {
        role: {
          type: "string",
          enum: ["ADMIN", "CUSTOMER", "all"],
          default: "all",
          description: "Which accounts to count.",
        },
      },
      additionalProperties: false,
    },
    defaultConfig: { role: "all" },
    cacheTtlSeconds: 60,
    resolve: async (ctx) => {
      const scope = (ctx.config.role as UserCountScope | undefined) ?? "all";
      return { kind: "stat", value: await countUsers(scope) };
    },
  }),

  defineDashboardWidget({
    key: "users.totals",
    title: "Users at a glance",
    description: "Total, active, and admin account counts.",
    icon: "users",
    category: "users",
    capability: "users:manage",
    kind: "list",
    sizes: ["S", "M"],
    configurable: false,
    cacheTtlSeconds: 120,
    resolve: async () => {
      const totals = await userTotals();
      return {
        kind: "list",
        items: [
          { label: "Total", value: totals.total },
          { label: "Active", value: totals.active },
          { label: "Admins", value: totals.admins },
        ],
      };
    },
  }),

  defineDashboardWidget({
    key: "users.recent_signups",
    title: "Recent signups",
    description: "The newest customer accounts.",
    icon: "user-check",
    category: "users",
    capability: "users:manage",
    kind: "list",
    sizes: ["M", "L"],
    configurable: false,
    cacheTtlSeconds: 60,
    resolve: async () => {
      const rows = await recentSignups(RECENT_LIMIT);
      return {
        kind: "list",
        items: rows.map((r) => ({
          name: r.name,
          email: r.email,
          createdAt: r.createdAt.toISOString(),
        })),
      };
    },
  }),

  defineDashboardWidget({
    key: "security.recent_logins",
    title: "Recent logins",
    // T20.14: now reads the login-attempt log — successes AND failures with a
    // reason — instead of just successful sessions, so ops can spot attacks.
    description: "The most recent sign-in attempts across accounts, with IP, device, and outcome.",
    icon: "log-in",
    category: "security",
    capability: "audit:read",
    kind: "list",
    sizes: ["M", "L"],
    configurable: false,
    cacheTtlSeconds: 30,
    resolve: async () => {
      const rows = await recentLoginAttempts(RECENT_LIMIT);
      return {
        kind: "list",
        items: rows.map((r) => ({
          email: r.email,
          ip: r.ipAddress,
          device: r.userAgent,
          success: r.success,
          failureReason: r.failureReason,
          method: r.method,
          at: r.at.toISOString(),
        })),
      };
    },
  }),

  defineDashboardWidget({
    key: "security.my_account",
    title: "My account security",
    description: "Your last login, IP, and active sessions.",
    icon: "shield",
    category: "security",
    capability: null, // any admin may see their OWN security summary
    kind: "list",
    sizes: ["M", "L"],
    configurable: false,
    selfScoped: true,
    cacheTtlSeconds: 30,
    resolve: async (ctx) => {
      const summary = await myAccountSummary(ctx.admin.id, ctx.now, SESSION_LIMIT);
      return {
        kind: "list",
        items: summary.sessions.map((s) => ({
          ip: s.ipAddress,
          device: s.userAgent,
          at: s.at.toISOString(),
        })),
      };
    },
  }),
];
