import {
  loadBestSellerOrders,
  loadBestSellers,
  loadOrdersForRevenue,
} from "../../../repositories/reports/commerce-report.repository.js";
import { getCurrencyConfig } from "../../currency/currency.service.js";
import { defineReport } from "../define.js";
import { QUEUE_PRIORITY } from "../report-jobs.js";
import { periodKey } from "../period.js";
import { buildCategorySeries, buildPeriodSeries, enumeratePeriodKeys } from "../series.js";
import type { ReportDefinition, ReportRow, ReportSeriesSpec } from "../types.js";

/**
 * The commerce reports (M43 T43.2a best sellers, T43.2f revenue over time).
 *
 * The sales report migrated in T43.1f lives with the tax one; these two are
 * new, and between them they answer the two questions an operator actually
 * opens a report to ask — which pieces sold, and what the money did over time.
 */

const ORDER_SCOPE = {
  kind: "scoped" as const,
  permission: "orders.report",
  ownerNote:
    "An order's user_id is its customer, not the operator who may read it. The " +
    "organisation narrowing applies; an :own grant is refused rather than widened.",
};

/**
 * How stale today's figure may be. A closed period is not governed by these —
 * it is held by `CLOSED_PERIOD_TTL` and retired by the invalidation hooks.
 *
 * Revenue is money that gets reconciled against the tax report, so it takes the
 * same five minutes. Best sellers takes thirty: nobody restocks on a
 * five-minute signal, and it is one of the expensive queries in the set.
 */
const BEST_SELLERS_TTL = 60 * 30;
const REVENUE_TTL = 300;

const bestSellersSeries: ReportSeriesSpec = {
  key: "measure",
  label: "By product",
  labelKey: "commerce_report.field.by_product",
  axis: "category",
  unit: "number",
};

const bestSellers: ReportDefinition = defineReport({
  key: "commerce.best_sellers",
  label: "Best sellers",
  labelKey: "commerce_report.commerce_best_sellers.label",
  description:
    "Products ranked by revenue or by units over the window, from the order lines' frozen " +
    "figures. Cancelled orders are excluded. The payload names the basis it was counted on.",
  descriptionKey: "commerce_report.commerce_best_sellers.description",
  category: "commerce",
  permission: "orders.report",
  filterSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      measure: {
        type: "string",
        enum: ["revenue", "units"],
        default: "revenue",
        label: "Rank by",
        labelKey: "commerce_report.filter.measure.label",
        description: "What decides the order. Both figures are always shown.",
        descriptionKey: "commerce_report.filter.measure.description",
        options: [
          {
            value: "revenue",
            label: "Revenue",
            labelKey: "commerce_report.filter.measure.option.revenue",
          },
          {
            value: "units",
            label: "Units sold",
            labelKey: "commerce_report.filter.measure.option.units",
          },
        ],
      },
      categoryTermId: {
        type: "string",
        label: "Category",
        labelKey: "commerce_report.filter.category.label",
        description: "Only products of this category.",
        descriptionKey: "commerce_report.filter.category.description",
      },
      brandTermId: {
        type: "string",
        label: "Brand",
        labelKey: "commerce_report.filter.brand.label",
        description: "Only products of this brand.",
        descriptionKey: "commerce_report.filter.brand.description",
      },
      minUnitPriceMinor: {
        type: "integer",
        minimum: 0,
        label: "Lowest price",
        labelKey: "commerce_report.filter.min_unit_price.label",
        description: "Only what was sold at this price or above, in the currency's smallest unit.",
        descriptionKey: "commerce_report.filter.min_unit_price.description",
      },
      maxUnitPriceMinor: {
        type: "integer",
        minimum: 0,
        label: "Highest price",
        labelKey: "commerce_report.filter.max_unit_price.label",
        description: "Only what was sold at this price or below, in the currency's smallest unit.",
        descriptionKey: "commerce_report.filter.max_unit_price.description",
      },
      customerGroupKey: {
        type: "string",
        label: "Customer group",
        labelKey: "commerce_report.filter.customer_group.label",
        description: "Only orders placed under this customer group.",
        descriptionKey: "commerce_report.filter.customer_group.description",
      },
      limit: {
        type: "integer",
        minimum: 1,
        maximum: 500,
        default: 50,
        label: "Number of rows",
        labelKey: "commerce_report.filter.limit.label",
        description: "The most rows the report shows.",
        descriptionKey: "commerce_report.filter.limit.description",
      },
    },
  },
  defaultRangeDays: 30,
  granularities: ["month", "day", "quarter", "year"],
  cachePolicy: { dataset: "orders", openPeriodTtlSeconds: BEST_SELLERS_TTL },
  scope: ORDER_SCOPE,
  queuePriority: QUEUE_PRIORITY.Merchandising,
  columns: [
    { key: "rank", label: "Rank", labelKey: "commerce_report.field.rank", type: "integer" },
    { key: "entryId", label: "Product", labelKey: "commerce_report.field.product", type: "text" },
    { key: "title", label: "Title", labelKey: "commerce_report.field.title", type: "text" },
    {
      key: "currency",
      label: "Currency",
      labelKey: "commerce_report.field.currency",
      type: "text",
    },
    {
      key: "units",
      label: "Units (net)",
      labelKey: "commerce_report.field.units_net",
      type: "integer",
    },
    {
      key: "unitsGross",
      label: "Units sold",
      labelKey: "commerce_report.field.units_sold",
      type: "integer",
    },
    {
      key: "unitsReturned",
      label: "Units returned",
      labelKey: "commerce_report.field.units_returned",
      type: "integer",
    },
    {
      key: "netMinor",
      label: "Net revenue",
      labelKey: "commerce_report.field.net_revenue",
      type: "money",
      currencyKey: "currency",
    },
    {
      key: "taxMinor",
      label: "Tax",
      labelKey: "commerce_report.field.tax",
      type: "money",
      currencyKey: "currency",
    },
    { key: "orders", label: "Orders", labelKey: "commerce_report.field.orders", type: "integer" },
  ],
  series: [bestSellersSeries],
  /**
   * The orders behind a product's figures (M59 T59.2, #399).
   *
   * ## Why `orders` and `netMinor` are drillable and `units` is not
   *
   * A measure may be opened only when it is an aggregate over the records this
   * returns, because the engine compares the two before it serves anything.
   * `orders` is `COUNT(DISTINCT ol.order_id)` and `netMinor` is
   * `SUM(ol.net_cents)` over exactly this population, so both reconcile.
   *
   * `units` does not. It is gross units LESS accepted returned units, netted
   * from `claim_items` — a second table these order records say nothing about.
   * Declaring it here would produce a drill-through that refused every time,
   * which reads as a broken feature rather than as the honest statement it
   * would actually be. `unitsGross` is arithmetically drillable and is left out
   * for a different reason: it is a decomposition of a figure nobody opens.
   *
   * 🔒 The record right is `orders.view`, not the `orders.report` that got the
   * caller here. Report rights are granted widely precisely because a report is
   * an aggregate: "which products sold" is a merchandising figure, "which
   * orders" is a list of transactions. And the customer's address on those
   * orders is a person's, so the email column carries the personal gate the
   * SUMMARY did not need — the aggregate names nobody, the records do.
   */
  drillThrough: {
    keys: ["entryId", "currency"],
    measures: ["orders", "netMinor"],
    recordPermission: "orders.view",
    // `users.personal.export` and not an `orders.personal` of its own: the
    // catalog's note beside it says an order export gains this gate the moment
    // it gains a column identifying a person, and this is that moment. The
    // right already means "may see the columns that identify a person", which
    // is exactly what is being asked here.
    personalColumnPermission: "users.personal.export",
    columns: [
      { key: "orderNumber", label: "Order", labelKey: "commerce_report.field.order", type: "text" },
      {
        key: "email",
        label: "Customer",
        labelKey: "commerce_report.field.customer",
        type: "text",
        personal: true,
        source: { model: "Order", column: "email" },
      },
      {
        key: "phone",
        label: "Phone",
        labelKey: "commerce_report.field.phone",
        type: "text",
        personal: true,
        source: { model: "Order", column: "phone" },
      },
      { key: "paidAt", label: "Paid", labelKey: "commerce_report.field.paid", type: "date" },
      {
        key: "currency",
        label: "Currency",
        labelKey: "commerce_report.field.currency",
        type: "text",
      },
      { key: "units", label: "Units", labelKey: "commerce_report.field.units", type: "integer" },
      {
        key: "netMinor",
        label: "Net revenue",
        labelKey: "commerce_report.field.net_revenue",
        type: "money",
        currencyKey: "currency",
      },
    ],
    async run(ctx) {
      const page = await loadBestSellerOrders({
        from: ctx.window.from,
        to: ctx.window.to,
        scope: ctx.scopeInput,
        categoryTermId: ctx.filters.categoryTermId as string | undefined,
        brandTermId: ctx.filters.brandTermId as string | undefined,
        minUnitPriceMinor: ctx.filters.minUnitPriceMinor as number | undefined,
        maxUnitPriceMinor: ctx.filters.maxUnitPriceMinor as number | undefined,
        customerGroupKey: ctx.filters.customerGroupKey as string | undefined,
        entryId: String(ctx.cell.entryId ?? ""),
        currency: String(ctx.cell.currency ?? ""),
        skip: ctx.page.skip,
        take: ctx.page.take,
      });
      return {
        records: page.records.map((r) => ({
          orderNumber: r.orderNumber,
          email: r.email,
          phone: r.phone,
          paidAt: r.paidAt ? r.paidAt.toISOString() : null,
          currency: r.currency,
          units: r.units,
          netMinor: r.netMinor,
        })),
        total: page.total,
        // The cell's own figure, recomputed over the WHOLE set rather than the
        // page — which is what the engine checks against the summary.
        measure: ctx.measure === "orders" ? page.total : page.netMinor,
      };
    },
  },
  async run(ctx) {
    const measure = (ctx.filters.measure as "revenue" | "units") ?? "revenue";
    const rows = await loadBestSellers({
      from: ctx.window.from,
      to: ctx.window.to,
      scope: ctx.scopeInput,
      categoryTermId: ctx.filters.categoryTermId as string | undefined,
      brandTermId: ctx.filters.brandTermId as string | undefined,
      minUnitPriceMinor: ctx.filters.minUnitPriceMinor as number | undefined,
      maxUnitPriceMinor: ctx.filters.maxUnitPriceMinor as number | undefined,
      customerGroupKey: ctx.filters.customerGroupKey as string | undefined,
      measure,
      limit: (ctx.filters.limit as number | undefined) ?? 50,
    });

    // M55 T55.7 — the basis is now computed rather than qualified. M40's claims
    // landed, so accepted returned units are subtracted per order LINE and the
    // report says what it actually counted. The old name `net_of_returns` is
    // deliberately not reused: it implies value, and no per-product value figure
    // is netted here (AC6).
    const linesWithoutFrozenNet = rows.reduce((sum, r) => sum + r.linesWithoutNet, 0);
    const returnedUnits = rows.reduce((sum, r) => sum + r.unitsReturned, 0);
    // Stamped at read time, and stated: the same past window asked again next
    // month gives a SMALLER net figure, because a claim accepted in the meantime
    // is attributed back to the window the unit was sold in. A figure that moves
    // is honest here and the disclosure is what makes it usable.
    const netAsOf = new Date().toISOString();

    const reportRows: ReportRow[] = rows.map((r, index) => ({
      rank: index + 1,
      entryId: r.entryId,
      title: r.title,
      currency: r.currency,
      units: r.units,
      unitsGross: r.unitsGross,
      unitsReturned: r.unitsReturned,
      netMinor: r.netMinor,
      taxMinor: r.taxMinor,
      orders: r.orders,
    }));

    return {
      rows: reportRows,
      series: [
        buildCategorySeries(
          {
            ...bestSellersSeries,
            unit: measure === "units" ? "integer" : "money",
            minorUnits: measure !== "units",
          },
          rows.map((r) => ({
            t: r.title || r.entryId,
            // The NET figure, so the chart and the ranking cannot disagree.
            v: measure === "units" ? r.units : r.netMinor,
          })),
          rows[0]?.currency,
        ),
      ],
      meta: {
        measure,
        basis: "net_of_returned_units",
        netAsOf,
        basisNote:
          `Units are net of accepted returned units as at ${netAsOf}, attributed to the order ` +
          "line they were sold on — so a claim accepted long afterwards is subtracted from the " +
          "window the unit sold in, not from the window it was accepted in. A past window's net " +
          "figure therefore keeps falling as late returns arrive; ask again and it may be lower. " +
          "A claim that was raised and refused subtracts nothing. Revenue is NOT netted: a " +
          "per-product credit figure is not derivable from a claim's requested value." +
          (returnedUnits === 0
            ? " No accepted return touches this window, so net and gross units are the same figure."
            : ""),
        excludes: "Cancelled orders. Only orders that settled inside the window are counted.",
        linesWithoutFrozenNet,
        ...(linesWithoutFrozenNet > 0
          ? {
              frozenNetNote:
                "Some order lines predate the frozen per-line net/tax and contribute units but no revenue.",
            }
          : {}),
      },
    };
  },
});

const revenueSeries: ReportSeriesSpec[] = [
  {
    key: "gross",
    label: "Gross",
    labelKey: "commerce_report.field.gross",
    axis: "time",
    unit: "money",
    minorUnits: true,
  },
  {
    key: "discount",
    label: "Discount",
    labelKey: "commerce_report.field.discount",
    axis: "time",
    unit: "money",
    minorUnits: true,
  },
  {
    key: "refunded",
    label: "Refunded",
    labelKey: "commerce_report.field.refunded",
    axis: "time",
    unit: "money",
    minorUnits: true,
  },
  {
    key: "net",
    label: "Net",
    labelKey: "commerce_report.field.net",
    axis: "time",
    unit: "money",
    minorUnits: true,
  },
];

interface RevenueBucket {
  period: string;
  currency: string;
  grossMinor: number;
  couponDiscountMinor: number;
  discretionaryDiscountMinor: number;
  refundedMinor: number;
  chargedMinor: number;
  taxMinor: number;
  orders: number;
}

const revenueOverTime: ReportDefinition = defineReport({
  key: "commerce.revenue_over_time",
  label: "Revenue over time",
  labelKey: "commerce_report.commerce_revenue_over_time.label",
  description:
    "Revenue by period with its decomposition — gross, discount, refunds, net — reported per " +
    "transaction currency and never converted. Reconciles with the tax report for the same window.",
  descriptionKey: "commerce_report.commerce_revenue_over_time.description",
  category: "commerce",
  permission: "orders.report",
  filterSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      currency: {
        type: "string",
        label: "Currency",
        labelKey: "commerce_report.filter.currency.label",
        description:
          "Only this currency. Amounts are never converted from one currency to another.",
        descriptionKey: "commerce_report.filter.currency.description",
      },
    },
  },
  defaultRangeDays: 90,
  granularities: ["month", "day", "quarter", "year"],
  cachePolicy: { dataset: "orders", openPeriodTtlSeconds: REVENUE_TTL },
  scope: ORDER_SCOPE,
  queuePriority: QUEUE_PRIORITY.Money,
  // What a schedule may set an anomaly band on (M59 T59.3). The window totals,
  // never a per-period row: a band is about the figure the schedule delivers.
  // Deliberately not `currencies` — a shop that took its first pound sterling
  // is not an anomaly, it is a Tuesday.
  alertMetrics: ["windowGrossMinor", "windowNetMinor", "windowOrders"],
  alertMetricLabels: {
    windowGrossMinor: { label: "Gross", labelKey: "commerce_report.field.gross" },
    windowNetMinor: { label: "Net", labelKey: "commerce_report.field.net" },
    windowOrders: { label: "Orders", labelKey: "commerce_report.field.orders" },
  },
  columns: [
    { key: "period", label: "Period", labelKey: "commerce_report.field.period", type: "text" },
    {
      key: "currency",
      label: "Currency",
      labelKey: "commerce_report.field.currency",
      type: "text",
    },
    {
      key: "grossMinor",
      label: "Gross",
      labelKey: "commerce_report.field.gross",
      type: "money",
      currencyKey: "currency",
    },
    {
      key: "couponDiscountMinor",
      label: "Coupon & campaign discount",
      labelKey: "commerce_report.field.coupon_campaign_discount",
      type: "money",
      currencyKey: "currency",
    },
    {
      key: "discretionaryDiscountMinor",
      label: "Discretionary discount",
      labelKey: "commerce_report.field.discretionary_discount",
      type: "money",
      currencyKey: "currency",
    },
    {
      key: "refundedMinor",
      label: "Refunded",
      labelKey: "commerce_report.field.refunded",
      type: "money",
      currencyKey: "currency",
    },
    {
      key: "netMinor",
      label: "Net",
      labelKey: "commerce_report.field.net",
      type: "money",
      currencyKey: "currency",
    },
    {
      key: "chargedMinor",
      label: "Charged",
      labelKey: "commerce_report.field.charged",
      type: "money",
      currencyKey: "currency",
    },
    {
      key: "taxMinor",
      label: "Tax",
      labelKey: "commerce_report.field.tax",
      type: "money",
      currencyKey: "currency",
    },
    { key: "orders", label: "Orders", labelKey: "commerce_report.field.orders", type: "integer" },
  ],
  series: revenueSeries,
  async run(ctx) {
    const orders = await loadOrdersForRevenue(ctx.window.from, ctx.window.to, ctx.scopeInput);
    const wanted = ctx.filters.currency as string | undefined;
    const buckets = new Map<string, RevenueBucket>();
    /** Refunded money no period can be given (#963 AC5) — reported, never dropped. */
    const undated = new Map<string, number>();
    const bucketFor = (period: string, currency: string): RevenueBucket => {
      const id = `${period}|${currency}`;
      let bucket = buckets.get(id);
      if (!bucket) {
        bucket = {
          period,
          currency,
          grossMinor: 0,
          couponDiscountMinor: 0,
          // M39 T39.3a gives discretionary discounts their own column. Until it
          // lands the component is EMPTY rather than folded into the coupon
          // figure — a zero that means "none recorded", not "none given".
          discretionaryDiscountMinor: 0,
          refundedMinor: 0,
          chargedMinor: 0,
          taxMinor: 0,
          orders: 0,
        };
        buckets.set(id, bucket);
      }
      return bucket;
    };

    for (const order of orders) {
      if (wanted && order.currency !== wanted) continue;
      const at = order.paidAt ?? new Date(0);
      const bucket = bucketFor(periodKey(at, ctx.granularity, ctx.period), order.currency);
      // Gross is what the goods and the carriage came to BEFORE any discount:
      // `totalCents = subtotal - discount + shipping` is the identity checkout
      // computes, so gross − discount === charged holds to the cent.
      bucket.grossMinor += order.subtotalCents + order.shippingCents;
      bucket.couponDiscountMinor += order.discountCents;
      bucket.chargedMinor += order.totalCents;
      bucket.taxMinor += order.vatCents;
      bucket.orders += 1;
      // A refund belongs to the period it was ISSUED, exactly as the tax report
      // attributes it — otherwise the two reports disagree about January. Each
      // attempt is one refund with its own date (#963); the previous shape took
      // the latest `OrderEvent` of type `refunded`, which a claim-issued refund
      // never writes, so this report dropped it too. The issue named the tax
      // and sales reports; this third surface had the same defect and is
      // repaired from the same source.
      for (const attempt of order.refundAttempts) {
        // What was held past the total was no sale (#79).
        const ofSaleMinor = attempt.amountMinor - attempt.pastTotalMinor;
        if (ofSaleMinor === 0) continue;
        bucketFor(
          periodKey(attempt.claimedAt, ctx.granularity, ctx.period),
          order.currency,
        ).refundedMinor += ofSaleMinor;
      }
      const undatedMinor =
        order.refundedCents - order.refundAttempts.reduce((sum, a) => sum + a.amountMinor, 0);
      if (undatedMinor > 0) {
        undated.set(order.currency, (undated.get(order.currency) ?? 0) + undatedMinor);
      }
    }

    const rows: ReportRow[] = [...buckets.values()]
      .sort((a, b) => a.period.localeCompare(b.period) || a.currency.localeCompare(b.currency))
      .map((b) => ({
        period: b.period,
        currency: b.currency,
        grossMinor: b.grossMinor,
        couponDiscountMinor: b.couponDiscountMinor,
        discretionaryDiscountMinor: b.discretionaryDiscountMinor,
        refundedMinor: b.refundedMinor,
        netMinor:
          b.grossMinor - b.couponDiscountMinor - b.discretionaryDiscountMinor - b.refundedMinor,
        chargedMinor: b.chargedMinor,
        taxMinor: b.taxMinor,
        orders: b.orders,
      }));

    // One currency per chart. A series mixing euros and pounds is a line whose
    // shape means nothing; one currency is charted and the payload says which,
    // so nothing is silently combined. The instance's default when it sold in
    // it, else the one with the most orders: amounts of two currencies cannot
    // be compared, and the one with small units would always have won.
    const orderCounts = new Map<string, number>();
    for (const row of rows) {
      const code = row.currency as string;
      orderCounts.set(code, (orderCounts.get(code) ?? 0) + (row.orders as number));
    }
    const { defaultCode } = await getCurrencyConfig();
    const seriesCurrency =
      defaultCode !== null && orderCounts.has(defaultCode)
        ? defaultCode
        : [...orderCounts.entries()].sort(
            (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
          )[0]?.[0];
    const keys = enumeratePeriodKeys(ctx.window, ctx.granularity, ctx.period);
    /** One column summed over the window, for one currency. */
    const totalIn = (currency: string | undefined, column: string): number =>
      rows.reduce(
        (sum, row) => (row.currency === currency ? sum + ((row[column] as number) ?? 0) : sum),
        0,
      );
    const windowTotal = (column: string): number => totalIn(seriesCurrency, column);
    const pick = (column: keyof RevenueBucket | "netMinor"): Map<string, number> => {
      const out = new Map<string, number>();
      for (const row of rows) {
        if (row.currency !== seriesCurrency) continue;
        out.set(row.period as string, (row[column] as number) ?? 0);
      }
      return out;
    };

    return {
      rows,
      series: seriesCurrency
        ? [
            buildPeriodSeries(revenueSeries[0]!, pick("grossMinor"), keys, seriesCurrency),
            buildPeriodSeries(revenueSeries[1]!, pick("couponDiscountMinor"), keys, seriesCurrency),
            buildPeriodSeries(revenueSeries[2]!, pick("refundedMinor"), keys, seriesCurrency),
            buildPeriodSeries(revenueSeries[3]!, pick("netMinor"), keys, seriesCurrency),
          ]
        : [],
      totalsByCurrency: [...orderCounts.keys()].sort().map((currency) => ({
        currency,
        grossMinor: totalIn(currency, "grossMinor"),
        netMinor: totalIn(currency, "netMinor"),
        refundedMinor: totalIn(currency, "refundedMinor"),
        orders: orderCounts.get(currency)!,
        undatedRefundedMinor: undated.get(currency) ?? 0,
      })),
      meta: {
        seriesCurrency: seriesCurrency ?? null,
        currencies: orderCounts.size,
        // The window's own totals, in the SERIES currency — the same honest cut
        // the chart already makes, and stated as such. They are here because an
        // anomaly rule needs a figure for the whole window rather than a row
        // per period (M59 T59.3), and because a reader who wants "what did the
        // window do" should not have to add the rows up themselves.
        windowCurrency: seriesCurrency ?? null,
        windowGrossMinor: windowTotal("grossMinor"),
        windowNetMinor: windowTotal("netMinor"),
        windowOrders: windowTotal("orders"),
        // 🔴 #963 AC5. Of every currency, not only the charted one: it is a
        // bookkeeping defect, and leaving one out would be a second way to lose
        // it. `totalsByCurrency` has it for each; a single one only when there is one.
        undatedRefundedMinor: undated.size > 1 ? null : ([...undated.values()][0] ?? 0),
        ...(orderCounts.size > 1
          ? {
              seriesCurrencyNote:
                "More than one transaction currency settled in this window. The rows carry every currency; the series charts one, the default when it sold in it, and nothing is converted.",
            }
          : {}),
        discretionaryDiscountNote:
          "Discretionary discounts get their own column with M39 T39.3a. Until then the component is zero rather than folded into the coupon figure.",
      },
    };
  },
});

export const commerceReports: ReportDefinition[] = [bestSellers, revenueOverTime];
