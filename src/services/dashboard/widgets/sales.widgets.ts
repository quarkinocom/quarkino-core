import {
  ordersByStatus,
  recentOrders,
  revenueBetween,
  revenuePerDay,
} from "../../../repositories/dashboard/dashboard-commerce.repository.js";
import { buildDaySeries, previousRange } from "../range.js";
import { defineDashboardWidget } from "./define.js";
import type { DashboardWidgetDefinition } from "./types.js";

const RECENT_LIMIT = 8;

/**
 * Sales & Orders widgets (M19 T19.5). All require `orders:manage`. Money is
 * integer EUR cents (VAT-inclusive), never floats; revenue is measured by when
 * the payment settled (`paid_at`) and excludes cancelled/refunded orders.
 */
export const salesWidgets: DashboardWidgetDefinition[] = [
  defineDashboardWidget({
    key: "sales.revenue",
    title: "Revenue",
    description: "Settled revenue over the range (EUR cents), with a prior-period delta.",
    icon: "euro",
    category: "sales",
    capability: "orders:manage",
    feature: "checkout",
    kind: "stat",
    sizes: ["M", "L"],
    configurable: false,
    cacheTtlSeconds: 300,
    resolve: async (ctx) => {
      const prev = previousRange(ctx.range);
      const org = ctx.admin.organizationId;
      const [current, previous] = await Promise.all([
        revenueBetween(ctx.range.since, ctx.range.until, org),
        revenueBetween(prev.since, prev.until, org),
      ]);
      return {
        kind: "stat",
        value: current,
        unit: "EUR_cents",
        delta: current - previous,
        deltaLabel: `vs previous ${ctx.range.days}d`,
      };
    },
  }),

  defineDashboardWidget({
    key: "orders.by_status",
    title: "Orders by status",
    description: "A count of orders in each status.",
    icon: "layers",
    category: "sales",
    capability: "orders:manage",
    feature: "checkout",
    kind: "list",
    sizes: ["S", "M"],
    configurable: false,
    cacheTtlSeconds: 120,
    resolve: async (ctx) => {
      const rows = await ordersByStatus(ctx.admin.organizationId);
      return { kind: "list", items: rows.map((r) => ({ status: r.status, count: r.count })) };
    },
  }),

  defineDashboardWidget({
    key: "sales.timeseries",
    title: "Revenue trend",
    description: "Settled revenue per day (EUR cents) over the range.",
    icon: "trending-up",
    category: "sales",
    capability: "orders:manage",
    feature: "checkout",
    kind: "timeseries",
    sizes: ["M", "L", "XL"],
    configurable: false,
    cacheTtlSeconds: 300,
    resolve: async (ctx) => {
      const perDay = await revenuePerDay(
        ctx.range.since,
        ctx.range.until,
        ctx.admin.organizationId,
        ctx.range.timeZone,
      );
      return { kind: "timeseries", groupBy: "day", series: buildDaySeries(perDay, ctx.range) };
    },
  }),

  defineDashboardWidget({
    key: "orders.recent",
    title: "Recent orders",
    description: "The most recent orders.",
    icon: "receipt",
    category: "sales",
    capability: "orders:manage",
    feature: "checkout",
    kind: "list",
    sizes: ["M", "L"],
    configurable: false,
    cacheTtlSeconds: 60,
    resolve: async (ctx) => {
      const rows = await recentOrders(RECENT_LIMIT, ctx.admin.organizationId);
      return {
        kind: "list",
        items: rows.map((r) => ({
          orderNumber: r.orderNumber,
          status: r.status,
          totalCents: r.totalCents,
          email: r.email,
          createdAt: r.createdAt.toISOString(),
        })),
      };
    },
  }),
];
