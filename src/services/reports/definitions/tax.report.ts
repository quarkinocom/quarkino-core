import { defineReport } from "../define.js";
import { QUEUE_PRIORITY } from "../report-jobs.js";
import type { ReportComponent } from "../report-aggregate.js";
import { salesReport, taxReport, type ReportQuery } from "../tax-report.service.js";
import type { ReportDefinition, ReportRow, ReportRunContext } from "../types.js";

/**
 * The tax and sales reports, as definitions (M43 T43.1f).
 *
 * The migration is the proof that the engine can express what already existed.
 * Nothing about the ARITHMETIC moved: `buildTaxReport` and `buildSalesReport`
 * are the same pure aggregators, fed by the same repository read of settled
 * orders' frozen snapshots, bucketed by the same zone- and calendar-aware
 * `period.ts`. What changed is everything around them — the route, the
 * response schema, the CSV writer and the absence of a cache are all gone, and
 * the two reports are now data.
 *
 * ## Why the rows are FLAT
 *
 * The tax report's natural shape is nested: a group with its tax split by
 * component. The engine's row contract is flat, so a group with three
 * components becomes three rows repeating the group totals — which is exactly
 * what `taxReportToCsv` already emitted, so the CSV is unchanged and the JSON
 * now says the same thing the file always did. `totals` moves to `meta` (a
 * single one only when a single currency settled; `totalsByCurrency` has each),
 * where
 * a report-level fact belongs.
 *
 * ## Scope
 *
 * Both are `orders.report`, narrowed by the acting organisation through the
 * shared helper. An order has no operator-owner column — `user_id` is the
 * CUSTOMER — so `scope.ownerNote` says so and an `:own` grant is refused
 * rather than quietly widened. The repository read is narrowed by the same
 * fragment, not by its old hard-coded `whereForOrg`.
 */

/**
 * Five minutes for the CURRENT period. Money is reconciled against these two
 * reports and a stale figure produces a wrong decision, so their tolerance is
 * the tightest in the set. A closed period is not governed by this at all — it
 * is held until a backdated write retires it.
 */
const TAX_OPEN_PERIOD_TTL = 300;

const MONEY_COLUMNS = ["netMinor", "taxMinor", "grossMinor", "refundedMinor"] as const;

const ORDER_SCOPE = {
  kind: "scoped" as const,
  permission: "orders.report",
  ownerNote:
    "An order's user_id is its customer, not the operator who may read it. The " +
    "organisation narrowing applies; an :own grant is refused rather than widened.",
};

/** The query the aggregators already take, built from the engine's context. */
function queryFrom(ctx: ReportRunContext): ReportQuery {
  return {
    from: ctx.window.from,
    to: ctx.window.to,
    granularity: ctx.granularity,
    period: ctx.period,
    organizationId: ctx.actor.organizationId,
    scope: ctx.scopeInput,
  };
}

/** One flattened row per (group × component); a component-less group is one row. */
function flattenComponents(base: ReportRow, components: readonly ReportComponent[]): ReportRow[] {
  if (components.length === 0) {
    return [{ ...base, component: null, componentPercent: null, componentTaxMinor: null }];
  }
  return components.map((c) => ({
    ...base,
    component: c.key,
    componentPercent: c.percent,
    componentTaxMinor: c.amountMinor,
  }));
}

const taxReportDefinition: ReportDefinition = defineReport({
  key: "tax.vat_by_period",
  label: "Tax report — period × jurisdiction × bucket × component",
  labelKey: "commerce_report.tax_vat_by_period.label",
  description:
    "Net, tax and gross over the window, grouped by period, jurisdiction and tax bucket " +
    "(taxable / reverse_charge / export / exempt), with the tax split by component. Every " +
    "figure comes from the order's frozen snapshot, so a later rule change never moves a " +
    "past period.",
  descriptionKey: "commerce_report.tax_vat_by_period.description",
  category: "tax",
  permission: "orders.report",
  filterSchema: { type: "object", properties: {}, additionalProperties: false },
  defaultRangeDays: 30,
  granularities: ["month", "day", "quarter", "year"],
  cachePolicy: { dataset: "orders", openPeriodTtlSeconds: TAX_OPEN_PERIOD_TTL },
  scope: ORDER_SCOPE,
  queuePriority: QUEUE_PRIORITY.Money,
  columns: [
    { key: "period", label: "Period", labelKey: "commerce_report.field.period", type: "text" },
    {
      key: "jurisdiction",
      label: "Jurisdiction",
      labelKey: "commerce_report.field.jurisdiction",
      type: "text",
    },
    { key: "bucket", label: "Bucket", labelKey: "commerce_report.field.bucket", type: "text" },
    {
      key: "currency",
      label: "Currency",
      labelKey: "commerce_report.field.currency",
      type: "text",
    },
    {
      key: "netMinor",
      label: "Net",
      labelKey: "commerce_report.field.net",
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
    {
      key: "grossMinor",
      label: "Gross",
      labelKey: "commerce_report.field.gross",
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
    { key: "orders", label: "Orders", labelKey: "commerce_report.field.orders", type: "integer" },
    {
      key: "component",
      label: "Component",
      labelKey: "commerce_report.field.component",
      type: "text",
    },
    {
      key: "componentPercent",
      label: "Component %",
      labelKey: "commerce_report.field.component_pct",
      type: "percent",
    },
    {
      key: "componentTaxMinor",
      label: "Component tax",
      labelKey: "commerce_report.field.component_tax",
      type: "money",
      currencyKey: "currency",
    },
  ],
  async run(ctx) {
    const report = await taxReport(queryFrom(ctx));
    const rows = report.groups.flatMap((g) =>
      flattenComponents(
        {
          period: g.period,
          jurisdiction: g.jurisdiction,
          bucket: g.bucket,
          currency: g.currency,
          netMinor: g.netMinor,
          taxMinor: g.taxMinor,
          grossMinor: g.grossMinor,
          refundedMinor: g.refundedMinor,
          orders: g.orders,
        },
        g.components,
      ),
    );
    return { rows, meta: { ...report.totals }, totalsByCurrency: report.totalsByCurrency };
  },
});

const salesReportDefinition: ReportDefinition = defineReport({
  key: "commerce.sales_by_period",
  label: "Sales report — period × currency × customer group × supply kind",
  labelKey: "commerce_report.commerce_sales_by_period.label",
  description:
    "Net, tax and gross with order counts, reported per transaction currency and never " +
    "converted. Computed from order snapshots.",
  descriptionKey: "commerce_report.commerce_sales_by_period.description",
  category: "commerce",
  permission: "orders.report",
  filterSchema: { type: "object", properties: {}, additionalProperties: false },
  defaultRangeDays: 30,
  granularities: ["month", "day", "quarter", "year"],
  cachePolicy: { dataset: "orders", openPeriodTtlSeconds: TAX_OPEN_PERIOD_TTL },
  scope: ORDER_SCOPE,
  queuePriority: QUEUE_PRIORITY.Money,
  columns: [
    { key: "period", label: "Period", labelKey: "commerce_report.field.period", type: "text" },
    {
      key: "currency",
      label: "Currency",
      labelKey: "commerce_report.field.currency",
      type: "text",
    },
    {
      key: "customerGroup",
      label: "Customer group",
      labelKey: "commerce_report.field.customer_group",
      type: "text",
    },
    {
      key: "supplyKind",
      label: "Supply kind",
      labelKey: "commerce_report.field.supply_kind",
      type: "text",
    },
    {
      key: "netMinor",
      label: "Net",
      labelKey: "commerce_report.field.net",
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
    {
      key: "grossMinor",
      label: "Gross",
      labelKey: "commerce_report.field.gross",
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
    { key: "orders", label: "Orders", labelKey: "commerce_report.field.orders", type: "integer" },
  ],
  async run(ctx) {
    const report = await salesReport(queryFrom(ctx));
    return {
      rows: report.rows.map((r) => ({ ...r })),
      meta: { ...report.totals },
      totalsByCurrency: report.totalsByCurrency,
    };
  },
});

export const taxReports: ReportDefinition[] = [taxReportDefinition, salesReportDefinition];

/** The money columns both reports share — read by the reconciliation test. */
export const TAX_MONEY_COLUMNS = MONEY_COLUMNS;
