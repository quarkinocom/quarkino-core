import {
  ordersByStatus,
  recentOrders,
  revenueBetween,
  revenuePerDay,
} from "../../../repositories/dashboard/dashboard-commerce.repository.js";
import { getCurrencyConfig } from "../../currency/currency.service.js";
import { buildDaySeries, previousRange } from "../range.js";
import { defineDashboardWidget } from "./define.js";
import type { DashboardWidgetDefinition } from "./types.js";

const RECENT_LIMIT = 8;

/**
 * The currency the revenue widgets are stated in: the instance default, or null
 * when none is configured (then every order counts, as before). Orders in
 * another currency are not added into it: a total of euros plus dollars has no
 * unit, and the panel would label it with the wrong one (#134).
 */
async function revenueCurrency(): Promise<string | null> {
  return (await getCurrencyConfig()).defaultCode;
}

/**
 * Sales & Orders widgets (M19 T19.5). All require `orders:manage`. Money is
 * integer minor units (VAT-inclusive), never floats; revenue is measured by when
 * the payment settled (`paid_at`) and excludes cancelled/refunded orders.
 */
export const salesWidgets: DashboardWidgetDefinition[] = [
  defineDashboardWidget({
    key: "sales.revenue",
    title: "Revenue",
    titleKey: "commerce_widget.sales_revenue.title",
    description:
      "Settled revenue over the range (minor units, in the default currency), with a prior-period delta.",
    descriptionKey: "commerce_widget.sales_revenue.description",
    icon: "euro",
    category: "sales",
    capability: "orders:manage",
    answersFor: { kind: "organization" },
    feature: "checkout",
    kind: "stat",
    sizes: ["M", "L"],
    configurable: false,
    cacheTtlSeconds: 300,
    resolve: async (ctx) => {
      const prev = previousRange(ctx.range);
      const org = ctx.admin.organizationId;
      const currency = await revenueCurrency();
      const [current, previous] = await Promise.all([
        revenueBetween(ctx.range.since, ctx.range.until, org, currency),
        revenueBetween(prev.since, prev.until, org, currency),
      ]);
      return {
        kind: "stat",
        value: current,
        unit: "minor_units",
        currency,
        delta: current - previous,
        deltaLabel: `vs previous ${ctx.range.days}d`,
      };
    },
  }),

  defineDashboardWidget({
    key: "orders.by_status",
    title: "Orders by status",
    titleKey: "commerce_widget.orders_by_status.title",
    description: "A count of orders in each status.",
    descriptionKey: "commerce_widget.orders_by_status.description",
    icon: "layers",
    category: "sales",
    capability: "orders:manage",
    answersFor: { kind: "organization" },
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
    titleKey: "commerce_widget.sales_timeseries.title",
    description: "Settled revenue per day (minor units, in the default currency) over the range.",
    descriptionKey: "commerce_widget.sales_timeseries.description",
    icon: "trending-up",
    category: "sales",
    capability: "orders:manage",
    answersFor: { kind: "organization" },
    feature: "checkout",
    kind: "timeseries",
    sizes: ["M", "L", "XL"],
    configurable: false,
    cacheTtlSeconds: 300,
    resolve: async (ctx) => {
      const currency = await revenueCurrency();
      const perDay = await revenuePerDay(
        ctx.range.since,
        ctx.range.until,
        ctx.admin.organizationId,
        ctx.range.timeZone,
        currency,
      );
      return {
        kind: "timeseries",
        groupBy: "day",
        unit: "minor_units",
        currency,
        series: buildDaySeries(perDay, ctx.range),
      };
    },
  }),

  defineDashboardWidget({
    key: "orders.recent",
    title: "Recent orders",
    titleKey: "commerce_widget.orders_recent.title",
    description: "The most recent orders.",
    descriptionKey: "commerce_widget.orders_recent.description",
    icon: "receipt",
    category: "sales",
    capability: "orders:manage",
    answersFor: { kind: "organization" },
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
          currency: r.currency,
          email: r.email,
          createdAt: r.createdAt.toISOString(),
        })),
      };
    },
  }),
];
