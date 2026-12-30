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
import { buildDaySeries, changeFrom, previousRange } from "../range.js";
import { defineDashboardWidget } from "./define.js";
import { againstPrevious } from "./labels.js";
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
    titleKey: "dashboard_widget.users_signups.title",
    description: "New customers over the selected range, with a per-day trend and delta.",
    descriptionKey: "dashboard_widget.users_signups.description",
    icon: "user-plus",
    category: "users",
    capability: "users:manage",
    // Accounts are the instance's, as the users list is (#222).
    answersFor: { kind: "instance", permission: "users.list" },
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
        ...changeFrom(current, previous),
        ...againstPrevious(ctx.range),
        spark: series.map((p) => p.v),
      };
    },
  }),

  defineDashboardWidget({
    key: "users.count",
    title: "User count",
    titleKey: "dashboard_widget.users_count.title",
    description: "A single user count you can scope to admins, customers, or everyone.",
    descriptionKey: "dashboard_widget.users_count.description",
    icon: "hash",
    category: "users",
    capability: "users:manage",
    // Accounts are the instance's, as the users list is (#222).
    answersFor: { kind: "instance", permission: "users.list" },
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
          label: "Accounts",
          labelKey: "dashboard_widget.users_count.option.role.label",
          description: "Which accounts to count.",
          descriptionKey: "dashboard_widget.users_count.option.role.description",
          options: [
            {
              value: "ADMIN",
              label: "Administrators",
              labelKey: "dashboard_widget.users_count.option.role.value.admin",
            },
            {
              value: "CUSTOMER",
              label: "Customers",
              labelKey: "dashboard_widget.users_count.option.role.value.customer",
            },
            {
              value: "all",
              label: "Everyone",
              labelKey: "dashboard_widget.users_count.option.role.value.all",
            },
          ],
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
    titleKey: "dashboard_widget.users_totals.title",
    description: "Total, active, and admin account counts.",
    descriptionKey: "dashboard_widget.users_totals.description",
    icon: "users",
    category: "users",
    capability: "users:manage",
    // Accounts are the instance's, as the users list is (#222).
    answersFor: { kind: "instance", permission: "users.list" },
    kind: "list",
    sizes: ["S", "M"],
    configurable: false,
    cacheTtlSeconds: 120,
    resolve: async () => {
      const totals = await userTotals();
      return {
        kind: "list",
        items: [
          {
            label: "Total",
            labelKey: "dashboard_widget.users_totals.item.total",
            value: totals.total,
          },
          {
            label: "Active",
            labelKey: "dashboard_widget.users_totals.item.active",
            value: totals.active,
          },
          {
            label: "Admins",
            labelKey: "dashboard_widget.users_totals.item.admins",
            value: totals.admins,
          },
        ],
      };
    },
  }),

  defineDashboardWidget({
    key: "users.recent_signups",
    title: "Recent signups",
    titleKey: "dashboard_widget.users_recent_signups.title",
    description: "The newest customer accounts.",
    descriptionKey: "dashboard_widget.users_recent_signups.description",
    icon: "user-check",
    category: "users",
    capability: "users:manage",
    // Accounts are the instance's, as the users list is (#222).
    answersFor: { kind: "instance", permission: "users.list" },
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
    titleKey: "dashboard_widget.security_recent_logins.title",
    // T20.14: now reads the login-attempt log — successes AND failures with a
    // reason — instead of just successful sessions, so ops can spot attacks.
    description: "The most recent sign-in attempts across accounts, with IP, device, and outcome.",
    descriptionKey: "dashboard_widget.security_recent_logins.description",
    icon: "log-in",
    category: "security",
    capability: "audit:read",
    answersFor: { kind: "instance", permission: "security.list" },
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
    titleKey: "dashboard_widget.security_my_account.title",
    description: "Your last login, IP, and active sessions.",
    descriptionKey: "dashboard_widget.security_my_account.description",
    icon: "shield",
    category: "security",
    capability: null, // any admin may see their OWN security summary
    answersFor: { kind: "self" },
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
