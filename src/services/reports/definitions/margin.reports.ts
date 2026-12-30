import { loadMarginRevenue } from "../../../repositories/reports/margin.repository.js";
import { convertSpend } from "../../currency/spend-conversion.js";
import { getDefaultCurrency } from "../../currency/currency.service.js";
import { costOfGoodsSold } from "../../inventory/cost-of-goods.js";
import { methodsInWindow } from "../../inventory/costing-policy.js";
import { defineReport } from "../define.js";
import { QUEUE_PRIORITY } from "../report-jobs.js";
import type { ReportDefinition, ReportRow } from "../types.js";

/**
 * What the period actually earned (M67 T67.3, #400).
 *
 * ## Why this could not be built before T67.1
 *
 * #400 says so itself, and the breakdown made it an ordering constraint rather
 * than a note: margin is revenue minus **cost of goods sold**, and until a
 * costing method was declared there was no defined answer to what the goods
 * cost. Buy at 100 and at 120, sell one — FIFO says the margin is one thing and
 * weighted average says another, and both are correct. A margin figure without
 * its method is not comparable to anybody else's, including this shop's own
 * from last quarter.
 *
 * So `meta.costingMethod` is not decoration. It is the unit the number is in.
 *
 * ## 🔴 What `meta` carries, and why each entry is load-bearing
 *
 * - **`costingMethod`** — and `costingMethodsInWindow` when the window spans a
 *   change. One figure covering two bases, presented as one, is the defect
 *   D67.1a exists to prevent, and the only place it can be shown is here.
 * - **`costCoverage`** — the fraction of what left the shelf that had a cost
 *   behind it. A margin at 40% coverage is not a margin; without this it is
 *   indistinguishable from one at 100%, and it is *better-looking*, because the
 *   uncosted units cost nothing.
 * - **`uncostedUnits`** — the exclusion made visible (AC 3). Valuing them at
 *   zero would report a margin of 100% on them, which is the most flattering
 *   possible wrong answer and therefore the least questioned.
 * - **`currency`** and **`unconvertibleRevenue`** — the figure is in the base
 *   currency because cost only exists there, and revenue in a currency with no
 *   rate is **named, never dropped and never coerced** (#686's rule, and this
 *   report reuses `convertSpend` rather than restating it).
 *
 * ## Revenue and cost are cut the same way
 *
 * A return accepted in March reduces March's revenue and returns March's stock,
 * because that is where the `returned_in` movement lands. Best sellers
 * deliberately does the opposite — it subtracts a return from the window the
 * unit was SOLD in, so a claim today cannot suppress a product that sold well
 * this month — and borrowing that predicate here would have made the two halves
 * of this subtraction describe two different periods. Every individual query
 * would still be right, which is why that mistake survives review.
 */
const commerceMargin: ReportDefinition = defineReport({
  key: "commerce.margin",
  label: "Margin",
  labelKey: "commerce_report.commerce_margin.label",
  description:
    "Revenue minus cost of goods sold, in the instance's base currency.\n\n" +
    "The figure is only as meaningful as the costing method it was computed under, so the " +
    "method is stated in the response — and when the window spans a change of method, both are " +
    "named with the boundary between them.\n\n" +
    "Stock that left without a recorded cost is EXCLUDED, never valued at zero, and the " +
    "coverage is reported beside the figure: a margin over a period where half the movements " +
    "were uncosted is not a margin, and valuing them at zero would report those sales at 100%.\n\n" +
    "Revenue in a currency with no exchange rate on or before the window's end is named " +
    "separately rather than dropped or converted at a guessed rate.",
  descriptionKey: "commerce_report.commerce_margin.description",
  category: "commerce",
  // 🔴 `inventory_cost.report`, not `orders.report` (AC 6). A margin report IS
  // a cost report: it discloses what the shop pays for its goods to anybody who
  // can subtract, and buying price is the number a supplier or a competitor
  // would most like to have. Gating it on the order desk's permission would
  // hand it to everyone who fulfils an order.
  permission: "inventory_cost.report",
  filterSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      productUnitId: {
        type: "string",
        label: "Product unit",
        labelKey: "commerce_report.filter.product_unit.label",
        description: "Counts the cost of this unit alone. The revenue is still the whole shop's.",
        descriptionKey: "commerce_report.filter.product_unit.description",
      },
    },
  },
  defaultRangeDays: 30,
  granularities: ["day", "month", "quarter", "year"],
  cachePolicy: { dataset: "inventory", openPeriodTtlSeconds: 60 * 15 },
  scope: {
    kind: "scoped" as const,
    // The COST permission, on both halves. A margin report discloses buying
    // price to anybody who can subtract, so the narrowing it obeys is the one
    // that governs cost rather than the one that governs the order desk.
    permission: "inventory_cost.report",
    ownerNote:
      "revenue is narrowed through the ORDER's organisation and cost through the stock unit's; " +
      "neither has an operator-owner column, so an :own grant is refused rather than widened. " +
      "An unnarrowed margin would subtract this tenant's cost from another tenant's revenue, " +
      "which is #686's shape one dimension over.",
  },
  queuePriority: QUEUE_PRIORITY.Merchandising,
  columns: [
    {
      key: "currency",
      label: "Currency",
      labelKey: "commerce_report.field.currency",
      type: "text",
    },
    {
      key: "revenueMinor",
      label: "Revenue",
      labelKey: "commerce_report.field.revenue",
      type: "money",
      currencyKey: "currency",
    },
    {
      key: "cogsMinor",
      label: "Cost of goods",
      labelKey: "commerce_report.field.cost_of_goods",
      type: "money",
      currencyKey: "currency",
    },
    {
      key: "marginMinor",
      label: "Margin",
      labelKey: "commerce_report.field.margin",
      type: "money",
      currencyKey: "currency",
    },
    {
      key: "marginPercent",
      label: "Margin %",
      labelKey: "commerce_report.field.margin_pct",
      type: "number",
    },
    {
      key: "costCoverage",
      label: "Cost coverage %",
      labelKey: "commerce_report.field.cost_coverage_pct",
      type: "number",
    },
  ],
  async run(ctx) {
    const base = await getDefaultCurrency();
    // `all_orgs` means the instance's own figure, and the costing policy the
    // instance declared governs it — which is the root organisation's row.
    const costOrganizationId =
      ctx.scopeInput.orgScope === "all_orgs" ? null : ctx.scopeInput.organizationId;
    const revenueRows = await loadMarginRevenue({
      from: ctx.window.from,
      to: ctx.window.to,
      scope: ctx.scopeInput,
    });

    // One instant for the whole window's conversion, and it is the window's
    // end — the same choice `convertSpend`'s own header defends, so a closed
    // period never re-converts at today's rate.
    const converted = await convertSpend(
      revenueRows.map((row) => ({ currencyCode: row.currency, costMinor: row.netMinor })),
      base.code,
      ctx.window.to,
    );

    const cost = await costOfGoodsSold({
      from: ctx.window.from,
      to: ctx.window.to,
      organizationId: costOrganizationId,
      ...(ctx.filters.productUnitId ? { productUnitId: ctx.filters.productUnitId as string } : {}),
    });

    const marginMinor = converted.convertedMinor - cost.cogsBaseMinor;
    const rows: ReportRow[] = [
      {
        currency: base.code,
        revenueMinor: converted.convertedMinor,
        cogsMinor: cost.cogsBaseMinor,
        marginMinor,
        // null rather than 0 on no revenue: a percentage of nothing is not
        // zero percent, and 0% reads as "we sold at cost".
        marginPercent:
          converted.convertedMinor === 0
            ? null
            : Math.round((marginMinor / converted.convertedMinor) * 1000) / 10,
        costCoverage: cost.coverage === null ? null : Math.round(cost.coverage * 1000) / 10,
      },
    ];

    const periods = await methodsInWindow(ctx.window.from, ctx.window.to, costOrganizationId);

    return {
      rows,
      meta: {
        basis:
          "settled orders' net revenue, converted to the base currency, minus cost of goods sold",
        currency: base.code,
        costingMethod: cost.method,
        // Present whenever the window spans a change. A single figure covering
        // two bases is the thing D67.1a exists to prevent, and a reader can
        // only know from here.
        // Serialised as text rather than as objects: `meta` is a flat
        // `Record<string, ReportCell>` by design, so a caller can render it
        // without knowing any report's shape.
        costingMethodsInWindow: periods
          .map(
            (period) =>
              `${period.method} from ${period.from.toISOString()}` +
              (period.until ? ` until ${period.until.toISOString()}` : ""),
          )
          .join(" · "),
        spansCostingMethodChange: periods.length > 1,
        costCoverage: cost.coverage,
        costedUnits: cost.costedUnits,
        uncostedUnits: cost.uncostedUnits,
        unexplainedUnits: cost.unexplainedUnits,
        revenueByCurrency: revenueRows
          .map(
            (row) =>
              `${row.currency}: gross ${row.grossMinor}, returned ${row.returnedMinor}, ` +
              `net ${row.netMinor}`,
          )
          .join(" · "),
        // Named, never dropped and never coerced — #686's rule, and the reason
        // this reuses `convertSpend` instead of restating it.
        unconvertibleRevenue: converted.unconvertible
          .map((entry) => `${entry.costMinor} ${entry.currencyCode} (${entry.reason})`)
          .join(" · "),
        hasUnconvertibleRevenue: converted.unconvertible.length > 0,
        convertedAt: converted.convertedAt.toISOString(),
      },
    };
  },
});

export const marginReports: ReportDefinition[] = [commerceMargin];
