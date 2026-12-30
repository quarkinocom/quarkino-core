import {
  loadClaimsForReason,
  loadReturnsByProduct,
  loadReturnsByReason,
} from "../../../repositories/reports/returns-report.repository.js";
import { defineReport } from "../define.js";
import { QUEUE_PRIORITY } from "../report-jobs.js";
import { buildCategorySeries } from "../series.js";
import type { ReportDefinition, ReportRow, ReportSeriesSpec } from "../types.js";

/**
 * Returns and claims (M43 T43.2e).
 *
 * ## Two reports, because there are two honest grains
 *
 * The task asks for volume and value "by reason and by product", and those are
 * not one row set. A claim has exactly one REASON, so credited value attributes
 * to a reason cleanly. It does not attribute to a PRODUCT — see the note on the
 * per-product report below, which is the whole reason this task was deferred
 * rather than approximated.
 *
 * Splitting them also keeps each report's columns fixed, which is what the
 * engine's declaration contract requires: a single report whose columns changed
 * with a `groupBy` filter would be two reports pretending to be one.
 *
 * ## Two dates, stated because the breakdown asked for a decision
 *
 * A claim raised in one period and finalised in the next belongs to different
 * periods for volume and for value, and the answer here is:
 *
 * - **Volume** buckets on `raised_at` — when the customer asked.
 * - **Credited value** buckets on the credit note's own `effective_at` — when
 *   the money went back.
 *
 * That is the treatment `document-report.service.ts` already applies and the
 * correct fiscal one: a note issued later than its invoice belongs to the later
 * period. The column labels say which, because two columns answering slightly
 * different questions about the same window is exactly the thing a reader
 * assumes away.
 */

const CLAIM_SCOPE = {
  kind: "scoped" as const,
  permission: "orders.report",
  ownerNote:
    "A claim belongs to an ORDER, whose user_id is its customer rather than the operator who " +
    "may read it. The organisation narrowing applies through the order; an :own grant is " +
    "refused rather than widened.",
};

/**
 * Five minutes. A returns queue is worked through during the day and the person
 * reading this report is usually the person clearing it, so a figure half an
 * hour old is a figure they have already made stale themselves.
 */
const RETURNS_TTL = 300;

const byReasonSeries: ReportSeriesSpec = {
  key: "claims",
  label: "Claims by reason",
  labelKey: "commerce_report.field.claims_by_reason",
  axis: "category",
  unit: "integer",
};

const returnsByReason: ReportDefinition = defineReport({
  key: "commerce.returns_by_reason",
  label: "Returns by reason",
  labelKey: "commerce_report.commerce_returns_by_reason.label",
  description:
    "Claims raised in the window by reason and by transaction currency, split by outcome, with " +
    "the value CREDITED in the window taken from the credit notes rather than from what was " +
    "asked for. Volume counts claims raised; credited value counts notes issued — a claim raised " +
    "in one period is often credited in the next.",
  descriptionKey: "commerce_report.commerce_returns_by_reason.description",
  category: "commerce",
  permission: "orders.report",
  filterSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      reasonKey: {
        type: "string",
        label: "Return reason",
        labelKey: "commerce_report.filter.return_reason.label",
        description: "Only returns asked for with this reason.",
        descriptionKey: "commerce_report.filter.return_reason.description",
      },
      limit: {
        type: "integer",
        minimum: 1,
        maximum: 200,
        default: 50,
        label: "Number of rows",
        labelKey: "commerce_report.filter.limit.label",
        description: "The most rows the report shows.",
        descriptionKey: "commerce_report.filter.limit.description",
      },
    },
  },
  defaultRangeDays: 90,
  granularities: ["month", "quarter", "year"],
  cachePolicy: { dataset: "orders", openPeriodTtlSeconds: RETURNS_TTL },
  scope: CLAIM_SCOPE,
  queuePriority: QUEUE_PRIORITY.Returns,
  // Claim volume is the signal worth alerting on (M59 T59.3): a return rate
  // that jumps is a quality problem that has already shipped. Credited value is
  // deliberately not offered — it buckets on the NOTE's date rather than the
  // claim's, so a band on it would compare two windows that mean subtly
  // different things.
  alertMetrics: ["claimsRaised"],
  alertMetricLabels: {
    claimsRaised: { label: "Claims raised", labelKey: "commerce_report.field.claims_raised" },
  },
  columns: [
    { key: "reasonKey", label: "Reason", labelKey: "commerce_report.field.reason", type: "text" },
    {
      key: "reasonName",
      label: "Reason name",
      labelKey: "commerce_report.field.reason_name",
      type: "text",
    },
    {
      key: "currency",
      label: "Currency",
      labelKey: "commerce_report.field.currency",
      type: "text",
    },
    {
      key: "claimsRaised",
      label: "Claims raised",
      labelKey: "commerce_report.field.claims_raised",
      type: "integer",
    },
    {
      key: "claimsResolved",
      label: "Resolved",
      labelKey: "commerce_report.field.resolved",
      type: "integer",
    },
    {
      key: "claimsRejected",
      label: "Rejected",
      labelKey: "commerce_report.field.rejected",
      type: "integer",
    },
    {
      key: "claimsOpen",
      label: "Still open",
      labelKey: "commerce_report.field.still_open",
      type: "integer",
    },
    {
      key: "itemsRequested",
      label: "Units claimed",
      labelKey: "commerce_report.field.units_claimed",
      type: "integer",
    },
    {
      key: "itemsAccepted",
      label: "Units accepted",
      labelKey: "commerce_report.field.units_accepted",
      type: "integer",
    },
    {
      key: "creditedMinor",
      // The label carries the date basis, because this column and the volume
      // ones beside it answer slightly different questions about one window.
      label: "Credited (notes issued in window)",
      labelKey: "commerce_report.field.credited_notes_issued_in_window",
      type: "money",
      currencyKey: "currency",
    },
    {
      key: "creditNotes",
      label: "Credit notes",
      labelKey: "commerce_report.field.credit_notes",
      type: "integer",
    },
  ],
  series: [byReasonSeries],
  /**
   * The claims behind a reason's volume (M59 T59.2, #399).
   *
   * ## Only the volume half is drillable, and that is the honest half
   *
   * This report's two halves bucket on different dates on purpose: volume on
   * `raised_at`, credited value on the credit note's `effective_at`. A
   * drill-through can be bound to one window, so `claimsRaised` is drillable
   * and `creditedMinor` is not — the notes behind a credited figure are a
   * different row set over a different date, and offering them under the same
   * cell would answer a question nobody asked with a number that looks like the
   * one they did.
   *
   * 🔒 `claims.view`, not the `orders.report` that ran the summary. A reason
   * breakdown is a quality signal; the claims under it are customers saying
   * what went wrong with their order. No personal column is exposed — the
   * records name the order, not the person — so no personal gate is declared,
   * which is the boot guard's rule working in the other direction.
   */
  drillThrough: {
    keys: ["reasonKey", "currency"],
    measures: ["claimsRaised"],
    recordPermission: "claims.view",
    columns: [
      { key: "orderNumber", label: "Order", labelKey: "commerce_report.field.order", type: "text" },
      { key: "raisedAt", label: "Raised", labelKey: "commerce_report.field.raised", type: "date" },
      { key: "stateKey", label: "State", labelKey: "commerce_report.field.state", type: "text" },
      { key: "outcome", label: "Outcome", labelKey: "commerce_report.field.outcome", type: "text" },
      {
        key: "currency",
        label: "Currency",
        labelKey: "commerce_report.field.currency",
        type: "text",
      },
    ],
    async run(ctx) {
      const page = await loadClaimsForReason({
        from: ctx.window.from,
        to: ctx.window.to,
        scope: ctx.scopeInput,
        reasonKey: ctx.filters.reasonKey as string | undefined,
        cellReasonKey: String(ctx.cell.reasonKey ?? ""),
        currency: String(ctx.cell.currency ?? ""),
        skip: ctx.page.skip,
        take: ctx.page.take,
      });
      return {
        records: page.records.map((r) => ({
          orderNumber: r.orderNumber,
          raisedAt: r.raisedAt.toISOString(),
          stateKey: r.stateKey,
          outcome: r.outcome,
          currency: r.currency,
        })),
        total: page.total,
        // One record per claim, so the count of records IS the cell's figure.
        measure: page.total,
      };
    },
  },
  async run(ctx) {
    const rows = await loadReturnsByReason({
      from: ctx.window.from,
      to: ctx.window.to,
      scope: ctx.scopeInput,
      reasonKey: ctx.filters.reasonKey as string | undefined,
      limit: (ctx.filters.limit as number | undefined) ?? 50,
    });

    const reportRows: ReportRow[] = rows.map((row) => ({ ...row }));
    const claimsRaised = rows.reduce((sum, row) => sum + row.claimsRaised, 0);
    const rejected = rows.reduce((sum, row) => sum + row.claimsRejected, 0);

    return {
      rows: reportRows,
      series: [
        buildCategorySeries(
          byReasonSeries,
          rows.map((row) => ({ t: row.reasonName || row.reasonKey, v: row.claimsRaised })),
        ),
      ],
      meta: {
        claimsRaised,
        rejectedClaims: rejected,
        // A rejected claim COUNTS in volume and credits nothing, which is
        // AC2 — and is the sentence somebody reading a returns figure needs,
        // because "returns" is ambiguous between the two.
        rejectedNote:
          "A rejected claim counts in the volume columns and contributes no credited value: it " +
          "was asked for and refused, which is a fact about the product as much as an accepted " +
          "one is.",
        dateBasis:
          "Volume is counted on the date a claim was RAISED. Credited value is counted on the " +
          "date its credit note took effect, which is often a later period — the same treatment " +
          "the tax report applies to a note issued after its invoice.",
        source:
          "Credited value comes from the credit notes themselves, joined to the claim that " +
          "caused them, never from the amount a claim asked for.",
      },
    };
  },
});

const byProductSeries: ReportSeriesSpec = {
  key: "units_claimed",
  label: "Units returned by product",
  labelKey: "commerce_report.field.units_returned_by_product",
  axis: "category",
  unit: "integer",
};

const returnsByProduct: ReportDefinition = defineReport({
  key: "commerce.returns_by_product",
  label: "Returns by product",
  labelKey: "commerce_report.commerce_returns_by_product.label",
  description:
    "Units claimed, accepted and rejected per product, against units sold in the SAME window, " +
    "with the return rate that identifies a listing problem. A product with no sales in the " +
    "window reports no rate rather than a division by zero. Carries NO money column — see the " +
    "report's own note for why a per-product credited value would be wrong.",
  descriptionKey: "commerce_report.commerce_returns_by_product.description",
  category: "commerce",
  permission: "orders.report",
  filterSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      reasonKey: {
        type: "string",
        label: "Return reason",
        labelKey: "commerce_report.filter.return_reason.label",
        description: "Only returns asked for with this reason.",
        descriptionKey: "commerce_report.filter.return_reason.description",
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
  defaultRangeDays: 90,
  granularities: ["month", "quarter", "year"],
  cachePolicy: { dataset: "orders", openPeriodTtlSeconds: RETURNS_TTL },
  scope: CLAIM_SCOPE,
  queuePriority: QUEUE_PRIORITY.Returns,
  columns: [
    { key: "entryId", label: "Product", labelKey: "commerce_report.field.product", type: "text" },
    { key: "title", label: "Title", labelKey: "commerce_report.field.title", type: "text" },
    { key: "claims", label: "Claims", labelKey: "commerce_report.field.claims", type: "integer" },
    {
      key: "unitsClaimed",
      label: "Units claimed",
      labelKey: "commerce_report.field.units_claimed",
      type: "integer",
    },
    {
      key: "unitsAccepted",
      label: "Units accepted",
      labelKey: "commerce_report.field.units_accepted",
      type: "integer",
    },
    {
      key: "unitsRejected",
      label: "Units rejected",
      labelKey: "commerce_report.field.units_rejected",
      type: "integer",
    },
    {
      key: "unitsSold",
      label: "Units sold in window",
      labelKey: "commerce_report.field.units_sold_in_window",
      type: "integer",
    },
    {
      key: "returnRatePercent",
      label: "Return rate %",
      labelKey: "commerce_report.field.return_rate_pct",
      type: "percent",
    },
  ],
  series: [byProductSeries],
  async run(ctx) {
    const rows = await loadReturnsByProduct({
      from: ctx.window.from,
      to: ctx.window.to,
      scope: ctx.scopeInput,
      reasonKey: ctx.filters.reasonKey as string | undefined,
      limit: (ctx.filters.limit as number | undefined) ?? 50,
    });

    const reportRows: ReportRow[] = rows.map((row) => ({
      ...row,
      // AC3 — no sales in the window means NO RATE. Zero would read as "nothing
      // comes back", which is the opposite of what an empty denominator means,
      // and a division by zero would read as infinity or crash the renderer.
      returnRatePercent:
        row.unitsSold > 0 ? Math.round((row.unitsClaimed / row.unitsSold) * 10000) / 100 : null,
    }));
    const withoutSales = rows.filter((row) => row.unitsSold === 0).length;

    return {
      rows: reportRows,
      series: [
        buildCategorySeries(
          byProductSeries,
          rows.map((row) => ({ t: row.title || row.entryId, v: row.unitsClaimed })),
        ),
      ],
      meta: {
        products: rows.length,
        rateBasis:
          "Units CLAIMED over units sold in the same window. Claimed rather than accepted, " +
          "because a customer sending something back is the signal that identifies a listing " +
          "problem whether or not the claim was upheld.",
        productsWithoutSales: withoutSales,
        ...(withoutSales > 0
          ? {
              productsWithoutSalesNote:
                "Some products were returned in this window but sold none in it — an older sale " +
                "coming back. Their rate is blank rather than zero: an empty denominator is not " +
                "a rate of nothing.",
            }
          : {}),
        // The deliberate gap, stated in the payload rather than left as an
        // absence somebody fills in with an assumption.
        noCreditedValueNote:
          "There is deliberately no credited-value column here. A claim's credit note is issued " +
          "for an AMOUNT and is allocated pro-rata across every line of the invoice, so its " +
          "per-line figures credit products nobody returned — a correct fiscal allocation and a " +
          "wrong answer to what returns of this product cost. Credited value is reported by " +
          "REASON, where the attribution is exact, in commerce.returns_by_reason.",
      },
    };
  },
});

export const returnsReports: ReportDefinition[] = [returnsByReason, returnsByProduct];
