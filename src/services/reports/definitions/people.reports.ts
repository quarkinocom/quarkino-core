import {
  loadCohortOrders,
  loadCustomerValue,
} from "../../../repositories/reports/people-report.repository.js";
import { COHORT_CELL_STATUSES, buildCohortTable } from "../cohort.js";
import { defineReport } from "../define.js";
import { QUEUE_PRIORITY } from "../report-jobs.js";
import type { ReportDefinition, ReportRow } from "../types.js";

/**
 * The people reports (M43 T43.2c customer value).
 *
 * A customer report is personal data in aggregate form, and the aggregate is
 * the part most people forget to treat that way. So the identifying columns —
 * the email and the account id — are declared `personal` and gated behind
 * `users.export`, the same right that lets somebody take the customer list out
 * of the building. An operator without it still gets every figure: the counts,
 * the totals, the averages, the dates. What they do not get is who.
 */

/**
 * Six hours for the CURRENT period. Lifetime value is a slow-moving aggregate
 * read while planning a campaign, not while watching a dashboard, and one more
 * order does not move a year's figure enough to be worth re-running the scan.
 */
const CUSTOMER_VALUE_TTL = 60 * 60 * 6;

const customerValue: ReportDefinition = defineReport({
  key: "people.customer_value",
  label: "Customer value",
  labelKey: "commerce_report.people_customer_value.label",
  description:
    "Orders, total and average value, refunds and first/last order date per customer over the " +
    "window, per transaction currency. Guest and signed-in orders sharing an email, or the " +
    "phone of an order with no email, are one customer; the payload says so.",
  descriptionKey: "commerce_report.people_customer_value.description",
  category: "people",
  permission: "users.report",
  // Identifying columns need the right that lets somebody take the customer
  // list away, not merely the right to read a total.
  personalColumnPermission: "users.export",
  filterSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      customerGroupKey: {
        type: "string",
        label: "Customer group",
        labelKey: "commerce_report.filter.customer_group.label",
        description: "Only orders placed under this customer group.",
        descriptionKey: "commerce_report.filter.customer_group.description",
      },
      minTotalMinor: {
        type: "integer",
        minimum: 0,
        label: "Lowest total spend",
        labelKey: "commerce_report.filter.min_total.label",
        description:
          "Only customers who spent at least this much, in the currency's smallest unit.",
        descriptionKey: "commerce_report.filter.min_total.description",
      },
      maxTotalMinor: {
        type: "integer",
        minimum: 0,
        label: "Highest total spend",
        labelKey: "commerce_report.filter.max_total.label",
        description: "Only customers who spent at most this much, in the currency's smallest unit.",
        descriptionKey: "commerce_report.filter.max_total.description",
      },
      limit: {
        type: "integer",
        minimum: 1,
        maximum: 1000,
        default: 200,
        label: "Number of rows",
        labelKey: "commerce_report.filter.limit.label",
        description: "The most rows the report shows.",
        descriptionKey: "commerce_report.filter.limit.description",
      },
    },
  },
  defaultRangeDays: 365,
  granularities: ["year", "month", "quarter"],
  // `orders`, not a "customers" dataset: the aggregate READS orders, and the
  // invalidation hook that matters is a new or edited order.
  cachePolicy: { dataset: "orders", openPeriodTtlSeconds: CUSTOMER_VALUE_TTL },
  scope: {
    kind: "scoped",
    permission: "users.report",
    ownerNote:
      "The aggregate is over ORDERS, which carry no operator-owner column. The organisation " +
      "narrowing applies; an :own grant is refused rather than widened.",
  },
  queuePriority: QUEUE_PRIORITY.Background,
  columns: [
    { key: "rank", label: "Rank", labelKey: "commerce_report.field.rank", type: "integer" },
    // Both name their SOURCE, so `personal-data.ts` decides they are a
    // person's rather than this file asserting it twice (T43.3d). `User.email`
    // is on the erasure map's `replace` list and `User.id` is what the whole
    // classification links by; the boot guard checks the two agree.
    {
      key: "email",
      label: "Email",
      labelKey: "commerce_report.field.email",
      type: "text",
      personal: true,
      source: { model: "User", column: "email" },
    },
    {
      key: "phone",
      label: "Phone",
      labelKey: "commerce_report.field.phone",
      type: "text",
      personal: true,
      source: { model: "User", column: "phone" },
    },
    {
      key: "userId",
      label: "Account",
      labelKey: "commerce_report.field.account",
      type: "text",
      personal: true,
      source: { model: "User", column: "id" },
    },
    {
      key: "customerGroup",
      label: "Customer group",
      labelKey: "commerce_report.field.customer_group",
      type: "text",
    },
    {
      key: "currency",
      label: "Currency",
      labelKey: "commerce_report.field.currency",
      type: "text",
    },
    { key: "orders", label: "Orders", labelKey: "commerce_report.field.orders", type: "integer" },
    {
      key: "totalMinor",
      label: "Total",
      labelKey: "commerce_report.field.total",
      type: "money",
      currencyKey: "currency",
    },
    {
      key: "averageMinor",
      label: "Average order",
      labelKey: "commerce_report.field.average_order",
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
      key: "firstOrderAt",
      label: "First order",
      labelKey: "commerce_report.field.first_order",
      type: "date",
    },
    {
      key: "lastOrderAt",
      label: "Last order",
      labelKey: "commerce_report.field.last_order",
      type: "date",
    },
  ],
  async run(ctx) {
    const rows = await loadCustomerValue({
      from: ctx.window.from,
      to: ctx.window.to,
      scope: ctx.scopeInput,
      customerGroupKey: ctx.filters.customerGroupKey as string | undefined,
      minTotalMinor: ctx.filters.minTotalMinor as number | undefined,
      maxTotalMinor: ctx.filters.maxTotalMinor as number | undefined,
      limit: (ctx.filters.limit as number | undefined) ?? 200,
    });

    const reportRows: ReportRow[] = rows.map((r, index) => ({
      rank: index + 1,
      email: r.email,
      phone: r.phone,
      userId: r.userId,
      customerGroup: r.customerGroup,
      currency: r.currency,
      orders: r.orders,
      totalMinor: r.totalMinor,
      averageMinor: r.averageMinor,
      refundedMinor: r.refundedMinor,
      firstOrderAt: r.firstOrderAt.toISOString(),
      lastOrderAt: r.lastOrderAt.toISOString(),
    }));

    return {
      rows: reportRows,
      meta: {
        attribution:
          "Orders are attributed by EMAIL, and by phone where an order has no email. A person who ordered once as a guest and twice signed " +
          "in is one customer here, which is what a merchandiser means — and is a privacy " +
          "decision as much as a numeric one, because it links those orders to one identity.",
        personalColumns: ctx.personalColumns,
        ...(ctx.personalColumns
          ? {}
          : {
              personalColumnsNote:
                "The identifying columns are withheld: this actor does not hold users.export. Every figure is still exact.",
            }),
        customers: reportRows.length,
      },
    };
  },
});

/**
 * A day for the CURRENT period. Retention answers a question about months that
 * have already closed; the only cell a fresh order can move is the one the
 * report already declines to measure.
 */
const RETENTION_TTL = 60 * 60 * 24;

/** How many periods across the table runs when the caller does not say. */
const DEFAULT_PERIODS = 12;

const cohortRetention: ReportDefinition = defineReport({
  key: "people.cohort_retention",
  label: "Cohort retention",
  labelKey: "commerce_report.people_cohort_retention.label",
  description:
    "Customers grouped by the period of their FIRST order ever, and the share of each cohort " +
    "that ordered again in each period since. Cells a cohort has not lived long enough to fill " +
    "are marked as not yet measurable \u2014 never zero and never blank, because both of those " +
    "read as a retention collapse that did not happen. A cohort period nobody started in is " +
    "present with a size of zero rather than absent, so a quiet month is distinguishable from " +
    "a gap in the data.",
  descriptionKey: "commerce_report.people_cohort_retention.description",
  category: "people",
  permission: "users.report",
  filterSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      maxPeriods: {
        type: "integer",
        minimum: 1,
        maximum: 60,
        default: DEFAULT_PERIODS,
        label: "Number of periods",
        labelKey: "commerce_report.filter.periods.label",
        description: "How many periods after the first the table covers.",
        descriptionKey: "commerce_report.filter.periods.description",
      },
    },
  },
  defaultRangeDays: 365,
  // No `day`. Retention by day is not a question anybody asks of a shop, and it
  // is the one granularity whose period arithmetic needs civil-date walking in
  // two calendars to answer \u2014 a cost with no reader (AC 4).
  granularities: ["month", "quarter", "year"],
  cachePolicy: { dataset: "orders", openPeriodTtlSeconds: RETENTION_TTL },
  scope: {
    kind: "scoped",
    permission: "users.report",
    ownerNote:
      "The aggregate is over ORDERS, which carry no operator-owner column. The organisation " +
      "narrowing applies; an :own grant is refused rather than widened.",
  },
  // The first-order-ever scan is over the whole orders table, not the window,
  // so the ask is large before the window is (AC 6). The threshold rides
  // `heavyAboveDays` rather than a flag of its own: a quarter answers inline
  // and five years does not, and the size of the ask is what knows which.
  heavyAboveDays: 400,
  queuePriority: QUEUE_PRIORITY.Background,
  // 🔒 No personal columns. The report is a rate over a group; the identifying
  // columns of the people in it are what `people.customer_value` is for, and
  // that report gates them behind `users.export` (AC 5).
  columns: [
    { key: "cohort", label: "Cohort", labelKey: "commerce_report.field.cohort", type: "text" },
    {
      key: "cohortSize",
      label: "Cohort size",
      labelKey: "commerce_report.field.cohort_size",
      type: "integer",
    },
    {
      key: "periodsSince",
      label: "Periods since",
      labelKey: "commerce_report.field.periods_since",
      type: "integer",
    },
    {
      key: "returned",
      label: "Returned",
      labelKey: "commerce_report.field.returned",
      type: "integer",
    },
    {
      key: "ratePercent",
      label: "Retention",
      labelKey: "commerce_report.field.retention",
      type: "percent",
    },
    { key: "status", label: "Status", labelKey: "commerce_report.field.status", type: "text" },
  ],
  async run(ctx) {
    const orders = await loadCohortOrders({
      from: ctx.window.from,
      to: ctx.window.to,
      // Nothing after the report's own instant counts. Injected rather than
      // read, so a fixed-clock test measures the triangle and not how long the
      // suite took to get here.
      until: ctx.now,
      scope: ctx.scopeInput,
    });

    const table = buildCohortTable({
      orders,
      window: { from: ctx.window.from, to: ctx.window.to },
      granularity: ctx.granularity,
      period: ctx.period,
      maxPeriods: (ctx.filters.maxPeriods as number | undefined) ?? DEFAULT_PERIODS,
      now: ctx.now,
    });

    return {
      rows: table.rows,
      meta: {
        cohorts: table.cohorts,
        emptyCohorts: table.emptyCohorts,
        notYetMeasurable: table.notYetMeasurable,
        // `meta` is a flat cell map, so the vocabulary travels as a joined
        // string rather than an array — the same shape every other report's
        // meta uses, and enough for a consumer to check its switch is complete.
        statuses: COHORT_CELL_STATUSES.join(","),
        attribution:
          "A customer is an EMAIL, and their cohort is the period of their first paid order over " +
          "ALL TIME \u2014 not their first order inside the window. A window-local first order " +
          "would invent cohorts: ask for March to June and somebody who has been buying since " +
          "2024 becomes a new March customer, and their next purchase becomes retention.",
        incompleteCells:
          "A cell is measured only once its period has entirely passed. The CURRENT period is " +
          "marked as not yet measurable along with the future ones: a month three days old is " +
          "not a low-retention month, it is an unfinished one, and printing it beside finished " +
          "months is the same lie as a zero.",
      },
    };
  },
});

export const peopleReports: ReportDefinition[] = [customerValue, cohortRetention];
