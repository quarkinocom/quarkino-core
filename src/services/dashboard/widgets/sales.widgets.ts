import {
  ordersByStatus,
  recentOrders,
  revenueByCurrency,
  revenuePerDayByCurrency,
} from "../../../repositories/dashboard/dashboard-commerce.repository.js";
import { getCurrencyConfig } from "../../currency/currency.service.js";
import { buildDaySeries, changeFrom, previousRange } from "../range.js";
import { defineDashboardWidget } from "./define.js";
import { againstPrevious } from "./labels.js";
import type { DashboardWidgetDefinition } from "./types.js";

const RECENT_LIMIT = 8;

/**
 * The currency a revenue widget states its one figure in: the instance default,
 * or, with none set, the only one that settled. Null when there are several and
 * none is the default: a total of euros plus dollars has no unit (#134), so the
 * figures are then only in `byCurrency`.
 */
async function headlineCurrency(settled: readonly string[]): Promise<string | null> {
  const { defaultCode } = await getCurrencyConfig();
  return defaultCode ?? (settled.length === 1 ? settled[0]! : null);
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
      const [current, previous] = await Promise.all([
        revenueByCurrency(ctx.range.since, ctx.range.until, org),
        revenueByCurrency(prev.since, prev.until, org),
      ]);
      const codes = [...new Set([...current.keys(), ...previous.keys()])].sort();
      const figureOf = (code: string) => {
        const value = current.get(code) ?? 0;
        return { currency: code, value, ...changeFrom(value, previous.get(code) ?? 0) };
      };
      const currency = await headlineCurrency(codes);
      // Nothing settled is nothing in any currency; several with none to state
      // it in is no one figure.
      const headline = currency
        ? figureOf(currency)
        : codes.length === 0
          ? { value: 0, ...changeFrom(0, 0) }
          : null;
      return {
        kind: "stat",
        value: null,
        ...headline,
        unit: "minor_units",
        currency,
        byCurrency: codes.map(figureOf),
        ...againstPrevious(ctx.range),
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
      const perDay = await revenuePerDayByCurrency(
        ctx.range.since,
        ctx.range.until,
        ctx.admin.organizationId,
        ctx.range.timeZone,
      );
      const codes = [...perDay.keys()].sort();
      const seriesOf = (code: string) =>
        buildDaySeries(perDay.get(code) ?? new Map<string, number>(), ctx.range);
      const currency = await headlineCurrency(codes);
      return {
        kind: "timeseries",
        groupBy: "day",
        unit: "minor_units",
        currency,
        // With no one currency to draw, there is no one line.
        series: currency || codes.length === 0 ? seriesOf(currency ?? "") : [],
        byCurrency: codes.map((code) => ({ currency: code, series: seriesOf(code) })),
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
          phone: r.phone,
          createdAt: r.createdAt.toISOString(),
        })),
      };
    },
  }),
];
