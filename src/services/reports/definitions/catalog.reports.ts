import {
  firstCapturedPriceDay,
  loadDemandHolds,
  loadPriceHistory,
  loadUnitLabels,
  loadUnsoldStock,
  loadWaitlistJoins,
} from "../../../repositories/reports/catalog-report.repository.js";
import {
  loadBlockUsage,
  loadBlockUsageEntries,
} from "../../../repositories/reports/content-report.repository.js";
import { defineReport } from "../define.js";
import { QUEUE_PRIORITY } from "../report-jobs.js";
import { periodKey } from "../period.js";
import { buildPeriodSeries, enumeratePeriodKeys } from "../series.js";
import type { ReportDefinition, ReportRow, ReportSeriesSpec } from "../types.js";

/**
 * The catalogue reports (M43 T43.2b unsold stock, T43.2d unmet demand).
 *
 * Both read M38's data, and both are careful about the same thing: saying "we
 * do not know" where the data cannot answer, instead of deriving a number from
 * a proxy and presenting it as measured. A blank cell an operator can see is
 * worth more than a plausible figure they will act on.
 */

/**
 * Thirty minutes for the CURRENT period, both. Nobody restocks on a
 * five-minute signal and both are expensive queries; a closed period is held
 * by `CLOSED_PERIOD_TTL` and retired by the invalidation hooks instead.
 */
const UNSOLD_STOCK_TTL = 60 * 30;
const UNMET_DEMAND_TTL = 60 * 30;

const INVENTORY_SCOPE = {
  kind: "scoped" as const,
  permission: "inventory.report",
  ownerNote:
    "A product unit has no operator-owner column — stock belongs to the shop, not to whoever " +
    "recorded it. The organisation narrowing applies; an :own grant is refused rather than widened.",
};

const unsoldStock: ReportDefinition = defineReport({
  key: "catalog.unsold_stock",
  label: "Unsold and slow-moving stock",
  labelKey: "commerce_report.catalog_unsold_stock.label",
  description:
    "Units with no sale inside the window, with days in stock measured from the ledger's latest " +
    "stock-in movement and the acquisition value that movement recorded. A unit that predates " +
    "the ledger reports its age as unknown rather than guessing from an unrelated timestamp.",
  descriptionKey: "commerce_report.catalog_unsold_stock.description",
  category: "catalog",
  permission: "inventory.report",
  filterSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      categoryTermId: {
        type: "string",
        label: "Category",
        labelKey: "commerce_report.filter.category.label",
        description: "Only products of this category.",
        descriptionKey: "commerce_report.filter.category.description",
      },
      minDaysInStock: {
        type: "integer",
        minimum: 0,
        label: "Fewest days in stock",
        labelKey: "commerce_report.filter.min_days_in_stock.label",
        description: "Only what has been in stock at least this many days.",
        descriptionKey: "commerce_report.filter.min_days_in_stock.description",
      },
      maxDaysInStock: {
        type: "integer",
        minimum: 0,
        label: "Most days in stock",
        labelKey: "commerce_report.filter.max_days_in_stock.label",
        description: "Only what has been in stock at most this many days.",
        descriptionKey: "commerce_report.filter.max_days_in_stock.description",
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
  defaultRangeDays: 90,
  granularities: ["month", "day", "quarter", "year"],
  cachePolicy: { dataset: "inventory", openPeriodTtlSeconds: UNSOLD_STOCK_TTL },
  scope: INVENTORY_SCOPE,
  queuePriority: QUEUE_PRIORITY.Merchandising,
  columns: [
    { key: "productUnitId", label: "Unit", labelKey: "commerce_report.field.unit", type: "text" },
    { key: "code", label: "Code", labelKey: "commerce_report.field.code", type: "text" },
    {
      key: "availability",
      label: "Availability",
      labelKey: "commerce_report.field.availability",
      type: "text",
    },
    {
      key: "quantity",
      label: "Quantity",
      labelKey: "commerce_report.field.quantity",
      type: "integer",
    },
    {
      key: "daysInStock",
      label: "Days in stock",
      labelKey: "commerce_report.field.days_in_stock",
      type: "integer",
    },
    {
      key: "inStockSince",
      label: "In stock since",
      labelKey: "commerce_report.field.in_stock_since",
      type: "date",
    },
    {
      key: "currency",
      label: "Currency",
      labelKey: "commerce_report.field.currency",
      type: "text",
    },
    {
      key: "acquisitionValueMinor",
      label: "Acquisition value",
      labelKey: "commerce_report.field.acquisition_value",
      type: "money",
      currencyKey: "currency",
    },
  ],
  async run(ctx) {
    const rows = await loadUnsoldStock({
      from: ctx.window.from,
      to: ctx.window.to,
      scope: ctx.scopeInput,
      categoryTermId: ctx.filters.categoryTermId as string | undefined,
      minDaysInStock: ctx.filters.minDaysInStock as number | undefined,
      maxDaysInStock: ctx.filters.maxDaysInStock as number | undefined,
      limit: (ctx.filters.limit as number | undefined) ?? 200,
    });

    let unknownAge = 0;
    let valued = 0;
    let acquisitionTotal = 0;
    const reportRows: ReportRow[] = rows.map((r) => {
      if (r.daysInStock === null) unknownAge += 1;
      if (r.acquisitionValueMinor !== null) {
        valued += 1;
        acquisitionTotal += r.acquisitionValueMinor;
      }
      return {
        productUnitId: r.productUnitId,
        code: r.code,
        availability: r.availability,
        quantity: r.quantity,
        daysInStock: r.daysInStock,
        inStockSince: r.inStockSince ? r.inStockSince.toISOString() : null,
        // A blank value has no currency of its own; the shop's is not knowable
        // from a movement, so the column carries the acquisition currency only
        // when there is a figure to carry it.
        currency: r.acquisitionValueMinor === null ? null : "",
        acquisitionValueMinor: r.acquisitionValueMinor,
      };
    });

    return {
      rows: reportRows,
      meta: {
        clockRule:
          "Days in stock run from the LATEST stock_in or returned_in movement. A piece that was " +
          "sold and came back is capital tied up again from the day it came back.",
        unitsWithUnknownAge: unknownAge,
        ...(unknownAge > 0
          ? {
              unknownAgeNote:
                "These units have no stock-in movement — they predate the ledger — so their age is unknown rather than measured from an unrelated timestamp.",
            }
          : {}),
        unitsWithAcquisitionValue: valued,
        acquisitionValueTotalMinor: acquisitionTotal,
        acquisitionValueNote:
          "Blank where the movement recorded no unit cost. A blank is not a zero: the goods were not free, the price was not written down.",
      },
    };
  },
});

const demandSeries: ReportSeriesSpec[] = [
  {
    key: "expired_holds",
    label: "Expired holds",
    labelKey: "commerce_report.field.expired_holds",
    axis: "time",
    unit: "integer",
  },
  {
    key: "waitlist_joins",
    label: "Waitlist joins",
    labelKey: "commerce_report.field.waitlist_joins",
    axis: "time",
    unit: "integer",
  },
];

interface DemandRow {
  productUnitId: string;
  expiredHolds: number;
  expiredQuantity: number;
  releasedHolds: number;
  convertedHolds: number;
  waitlistJoins: number;
  waitlistNotified: number;
  waitlistPurchased: number;
}

const unmetDemand: ReportDefinition = defineReport({
  key: "catalog.unmet_demand",
  label: "Unmet demand",
  labelKey: "commerce_report.catalog_unmet_demand.label",
  description:
    "Holds that expired and waitlist joins per unit — people who wanted something and could not " +
    "have it. The two signals are reported separately because they are not the same evidence.",
  descriptionKey: "commerce_report.catalog_unmet_demand.description",
  category: "catalog",
  permission: "inventory.report",
  filterSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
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
  defaultRangeDays: 90,
  granularities: ["month", "day", "quarter", "year"],
  cachePolicy: { dataset: "inventory", openPeriodTtlSeconds: UNMET_DEMAND_TTL },
  scope: INVENTORY_SCOPE,
  queuePriority: QUEUE_PRIORITY.Merchandising,
  columns: [
    { key: "productUnitId", label: "Unit", labelKey: "commerce_report.field.unit", type: "text" },
    {
      key: "label",
      label: "Unit label",
      labelKey: "commerce_report.field.unit_label",
      type: "text",
    },
    {
      key: "expiredHolds",
      label: "Expired holds",
      labelKey: "commerce_report.field.expired_holds",
      type: "integer",
    },
    {
      key: "expiredQuantity",
      label: "Expired quantity",
      labelKey: "commerce_report.field.expired_quantity",
      type: "integer",
    },
    {
      key: "releasedHolds",
      label: "Released early",
      labelKey: "commerce_report.field.released_early",
      type: "integer",
    },
    {
      key: "convertedHolds",
      label: "Converted to a sale",
      labelKey: "commerce_report.field.converted_to_a_sale",
      type: "integer",
    },
    {
      key: "waitlistJoins",
      label: "Waitlist joins",
      labelKey: "commerce_report.field.waitlist_joins",
      type: "integer",
    },
    {
      key: "waitlistNotified",
      label: "Waitlist notified",
      labelKey: "commerce_report.field.waitlist_notified",
      type: "integer",
    },
    {
      key: "waitlistPurchased",
      label: "Waitlist fulfilled",
      labelKey: "commerce_report.field.waitlist_fulfilled",
      type: "integer",
    },
  ],
  series: demandSeries,
  async run(ctx) {
    const [holds, joins] = await Promise.all([
      loadDemandHolds(ctx.window.from, ctx.window.to, ctx.scopeInput),
      loadWaitlistJoins(ctx.window.from, ctx.window.to, ctx.scopeInput),
    ]);

    const rows = new Map<string, DemandRow>();
    const rowFor = (productUnitId: string): DemandRow => {
      let row = rows.get(productUnitId);
      if (!row) {
        row = {
          productUnitId,
          expiredHolds: 0,
          expiredQuantity: 0,
          releasedHolds: 0,
          convertedHolds: 0,
          waitlistJoins: 0,
          waitlistNotified: 0,
          waitlistPurchased: 0,
        };
        rows.set(productUnitId, row);
      }
      return row;
    };

    const expiredByPeriod = new Map<string, number>();
    for (const hold of holds) {
      const row = rowFor(hold.productUnitId);
      if (hold.status === "CONSUMED") {
        row.convertedHolds += 1;
        continue;
      }
      // Expired or released early? The sweep sets `releasedAt` only once
      // `expiresAt` has passed, so the comparison is the distinction — and it
      // is the whole point of the report: a hold somebody let go of is not
      // evidence that a piece was wanted and unavailable.
      const expired =
        hold.releasedAt !== null && hold.releasedAt.getTime() >= hold.expiresAt.getTime();
      if (!expired) {
        row.releasedHolds += 1;
        continue;
      }
      row.expiredHolds += 1;
      row.expiredQuantity += hold.quantity;
      const key = periodKey(hold.releasedAt!, ctx.granularity, ctx.period);
      expiredByPeriod.set(key, (expiredByPeriod.get(key) ?? 0) + 1);
    }

    const joinsByPeriod = new Map<string, number>();
    for (const join of joins) {
      const row = rowFor(join.productUnitId);
      row.waitlistJoins += 1;
      if (join.notifiedAt) row.waitlistNotified += 1;
      if (join.purchasedAt) row.waitlistPurchased += 1;
      const key = periodKey(join.createdAt, ctx.granularity, ctx.period);
      joinsByPeriod.set(key, (joinsByPeriod.get(key) ?? 0) + 1);
    }

    const limit = (ctx.filters.limit as number | undefined) ?? 200;
    const ordered = [...rows.values()]
      .sort(
        (a, b) =>
          b.expiredHolds + b.waitlistJoins - (a.expiredHolds + a.waitlistJoins) ||
          a.productUnitId.localeCompare(b.productUnitId),
      )
      .slice(0, limit);
    const labels = await loadUnitLabels(
      ordered.map((r) => r.productUnitId),
      ctx.scopeInput,
    );
    const keys = enumeratePeriodKeys(ctx.window, ctx.granularity, ctx.period);

    return {
      rows: ordered.map((r) => ({ ...r, label: labels.get(r.productUnitId) ?? r.productUnitId })),
      series: [
        buildPeriodSeries(demandSeries[0]!, expiredByPeriod, keys),
        buildPeriodSeries(demandSeries[1]!, joinsByPeriod, keys),
      ],
      meta: {
        expiryRule:
          "A hold counts as expired when it was released at or after its expiry. One released " +
          "earlier was given up deliberately and is reported separately; a consumed one became a sale.",
        signalNote:
          "Expired holds and waitlist joins are reported side by side, never summed. They are " +
          "different evidence and adding them would produce one figure meaning neither.",
        whyNote:
          "The data does not record WHY a hold expired — a customer who changed their mind and " +
          "one who was beaten to the piece look identical here.",
      },
    };
  },
});

/**
 * Five minutes for the OPEN period, and no invalidation hook at all.
 *
 * The short TTL is the whole freshness control here, and it is enough because
 * of what a bar is: today's row changes as the day goes on and every closed
 * day's row is final. `REPORT_DATASETS` carries the argument for why `prices`
 * has no hook — and why one would be actively wrong rather than merely absent.
 */
const PRICE_HISTORY_TTL = 60 * 5;

const PRICE_SCOPE = {
  kind: "scoped" as const,
  permission: "inventory.report",
  ownerNote:
    "A price bar has no operator-owner column and no organisation column of its own — it belongs " +
    "to the organisation its entry does, and both queries narrow on `entries.organization_id`. " +
    "An :own grant is refused rather than widened: what a product cost is the shop's fact, not " +
    "the fact of whoever last edited the price.",
};

/** One rolled-up bar, keyed by entry, currency and period. */
interface PriceBar {
  entryId: string;
  title: string;
  currency: string;
  period: string;
  firstDay: Date;
  lastDay: Date;
  listOpenMinor: number;
  listHighMinor: number;
  listLowMinor: number;
  listCloseMinor: number;
  effectiveOpenMinor: number;
  effectiveHighMinor: number;
  effectiveLowMinor: number;
  effectiveCloseMinor: number;
  samples: number;
}

/**
 * Roll daily bars up to the requested granularity.
 *
 * **Open takes the FIRST day's open and close the LAST day's close**, while
 * high and low take the extremes across the period. Averaging any of the four
 * would produce a number that is not a price anything was ever offered at —
 * plausible, smooth, and wrong — which is why the test for this uses a
 * three-day fixture whose average differs from every figure here.
 *
 * The period is cut by the SHARED `periodKey`, the same function every other
 * report uses, so a month here and a month in the sales report cannot come to
 * mean different things.
 */
function rollUp(
  rows: Awaited<ReturnType<typeof loadPriceHistory>>,
  ctx: Parameters<ReportDefinition["run"]>[0],
): PriceBar[] {
  const bars = new Map<string, PriceBar>();
  for (const row of rows) {
    const period = periodKey(row.day, ctx.granularity, ctx.period);
    const key = `${row.entryId}\u0000${row.currencyCode}\u0000${period}`;
    const existing = bars.get(key);
    if (!existing) {
      bars.set(key, {
        entryId: row.entryId,
        title: row.title,
        currency: row.currencyCode,
        period,
        firstDay: row.day,
        lastDay: row.day,
        listOpenMinor: row.listOpenMinor,
        listHighMinor: row.listHighMinor,
        listLowMinor: row.listLowMinor,
        listCloseMinor: row.listCloseMinor,
        effectiveOpenMinor: row.effectiveOpenMinor,
        effectiveHighMinor: row.effectiveHighMinor,
        effectiveLowMinor: row.effectiveLowMinor,
        effectiveCloseMinor: row.effectiveCloseMinor,
        samples: row.samples,
      });
      continue;
    }
    existing.samples += row.samples;
    existing.listHighMinor = Math.max(existing.listHighMinor, row.listHighMinor);
    existing.listLowMinor = Math.min(existing.listLowMinor, row.listLowMinor);
    existing.effectiveHighMinor = Math.max(existing.effectiveHighMinor, row.effectiveHighMinor);
    existing.effectiveLowMinor = Math.min(existing.effectiveLowMinor, row.effectiveLowMinor);
    // Decided by the DAY, not by arrival order: the loader orders by day, but a
    // rollup that depended on that would break silently the first time
    // somebody added a second ORDER BY column.
    if (row.day < existing.firstDay) {
      existing.firstDay = row.day;
      existing.listOpenMinor = row.listOpenMinor;
      existing.effectiveOpenMinor = row.effectiveOpenMinor;
    }
    if (row.day > existing.lastDay) {
      existing.lastDay = row.day;
      existing.listCloseMinor = row.listCloseMinor;
      existing.effectiveCloseMinor = row.effectiveCloseMinor;
    }
  }
  return [...bars.values()];
}

const priceHistory: ReportDefinition = defineReport({
  key: "catalog.price_history",
  label: "Price history",
  labelKey: "commerce_report.catalog_price_history.label",
  description:
    "What each product cost, per currency, over the window — the authored price and the price " +
    "after campaigns, as open/high/low/close bars. A period with no bar is ABSENT rather than " +
    "zero: it means nothing was observed, never that the product was free.",
  descriptionKey: "commerce_report.catalog_price_history.description",
  category: "catalog",
  permission: "inventory.report",
  filterSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      entryId: {
        type: "string",
        label: "Product",
        labelKey: "commerce_report.filter.product.label",
        description: "Only this product.",
        descriptionKey: "commerce_report.filter.product.description",
      },
      currencyCode: {
        type: "string",
        label: "Currency",
        labelKey: "commerce_report.filter.currency.label",
        description:
          "Only this currency. Amounts are never converted from one currency to another.",
        descriptionKey: "commerce_report.filter.currency.description",
      },
      limit: {
        type: "integer",
        minimum: 1,
        maximum: 1000,
        default: 100,
        label: "Number of price histories",
        labelKey: "commerce_report.filter.history_limit.label",
        description: "The most histories the report shows. Each is one product in one currency.",
        descriptionKey: "commerce_report.filter.history_limit.description",
      },
    },
  },
  defaultRangeDays: 90,
  granularities: ["day", "month", "quarter", "year"],
  cachePolicy: { dataset: "prices", openPeriodTtlSeconds: PRICE_HISTORY_TTL },
  scope: PRICE_SCOPE,
  queuePriority: QUEUE_PRIORITY.Merchandising,
  columns: [
    { key: "entryId", label: "Product", labelKey: "commerce_report.field.product", type: "text" },
    { key: "title", label: "Title", labelKey: "commerce_report.field.title", type: "text" },
    { key: "period", label: "Period", labelKey: "commerce_report.field.period", type: "text" },
    {
      key: "currency",
      label: "Currency",
      labelKey: "commerce_report.field.currency",
      type: "text",
    },
    {
      key: "listOpenMinor",
      label: "List open",
      labelKey: "commerce_report.field.list_open",
      type: "money",
      currencyKey: "currency",
    },
    {
      key: "listHighMinor",
      label: "List high",
      labelKey: "commerce_report.field.list_high",
      type: "money",
      currencyKey: "currency",
    },
    {
      key: "listLowMinor",
      label: "List low",
      labelKey: "commerce_report.field.list_low",
      type: "money",
      currencyKey: "currency",
    },
    {
      key: "listCloseMinor",
      label: "List close",
      labelKey: "commerce_report.field.list_close",
      type: "money",
      currencyKey: "currency",
    },
    {
      key: "effectiveOpenMinor",
      label: "Effective open",
      labelKey: "commerce_report.field.effective_open",
      type: "money",
      currencyKey: "currency",
    },
    {
      key: "effectiveHighMinor",
      label: "Effective high",
      labelKey: "commerce_report.field.effective_high",
      type: "money",
      currencyKey: "currency",
    },
    {
      key: "effectiveLowMinor",
      label: "Effective low",
      labelKey: "commerce_report.field.effective_low",
      type: "money",
      currencyKey: "currency",
    },
    {
      key: "effectiveCloseMinor",
      label: "Effective close",
      labelKey: "commerce_report.field.effective_close",
      type: "money",
      currencyKey: "currency",
    },
    {
      key: "samples",
      label: "Observations",
      labelKey: "commerce_report.field.observations",
      type: "integer",
    },
  ],
  async run(ctx) {
    const [rows, capturedSince] = await Promise.all([
      loadPriceHistory({
        from: ctx.window.from,
        to: ctx.window.to,
        scope: ctx.scopeInput,
        entryId: ctx.filters.entryId as string | undefined,
        currencyCode: ctx.filters.currencyCode as string | undefined,
        limit: (ctx.filters.limit as number | undefined) ?? 100,
      }),
      firstCapturedPriceDay(ctx.scopeInput),
    ]);

    const bars = rollUp(rows, ctx).sort(
      (a, b) =>
        a.entryId.localeCompare(b.entryId) ||
        a.currency.localeCompare(b.currency) ||
        a.period.localeCompare(b.period),
    );

    return {
      rows: bars.map((bar) => ({
        entryId: bar.entryId,
        title: bar.title,
        period: bar.period,
        currency: bar.currency,
        listOpenMinor: bar.listOpenMinor,
        listHighMinor: bar.listHighMinor,
        listLowMinor: bar.listLowMinor,
        listCloseMinor: bar.listCloseMinor,
        effectiveOpenMinor: bar.effectiveOpenMinor,
        effectiveHighMinor: bar.effectiveHighMinor,
        effectiveLowMinor: bar.effectiveLowMinor,
        effectiveCloseMinor: bar.effectiveCloseMinor,
        samples: bar.samples,
      })),
      meta: {
        samples: bars.reduce((total, bar) => total + bar.samples, 0),
        seriesCount: new Set(bars.map((bar) => `${bar.entryId}:${bar.currency}`)).size,
        capturedSince: capturedSince ? capturedSince.toISOString().slice(0, 10) : null,
        capturedSinceNote:
          "Nothing exists before this date and nothing can be recovered: a price is overwritten " +
          "in place, so the series begins where the recording began, not where the shop did.",
        sparseNote:
          "A period with no row was not observed — the price did not change and no sample fell " +
          "in it. It is absent rather than zero, because a zero here would read as free.",
        rollupRule:
          "A period coarser than a day takes the FIRST day's open and the LAST day's close, with " +
          "the highest high and the lowest low across it. Nothing is averaged: an average is not " +
          "a price anything was ever offered at.",
        currencyRule:
          "Each series is reported in the currency it was recorded in and is never converted. A " +
          "converted series would move every historical figure whenever the rate did.",
        basisNote:
          "The list figures are the authored price; the effective figures are that price after " +
          "campaigns in force at the moment of observation. Equal where no campaign applied.",
      },
    };
  },
});

/**
 * An hour. Which block types are placed where changes when somebody edits a
 * page, and the decision this report feeds \u2014 retiring a type \u2014 is
 * taken over weeks.
 */
const BLOCK_USAGE_TTL = 60 * 60;

const blockUsage: ReportDefinition = defineReport({
  key: "catalog.block_usage",
  label: "Block type usage",
  labelKey: "content_report.catalog_block_usage.label",
  description:
    "Every block type the instance offers, with how many times it is PLACED and how many " +
    "distinct entries it appears in \u2014 including the types placed nowhere, which are the " +
    "rows this report exists for.\n\n" +
    "The two counts are different questions and a retirement decision needs both: a type used " +
    "once on each of a hundred pages is a hundred conversations, and one used a hundred times on " +
    "a single page is one.\n\n" +
    "\u26a0\ufe0f A block type that is placed ANYWHERE cannot be deleted. The database refuses " +
    "it \u2014 a non-zero count here is not a " +
    "preference, it is the thing standing between the type and its removal, and it must be " +
    "emptied first.\n\n" +
    "The figures describe the composition AS IT STANDS, not the window: a block placed two years " +
    "ago and still on the page still blocks the deletion.",
  descriptionKey: "content_report.catalog_block_usage.description",
  category: "catalog",
  permission: "content_types.report",
  filterSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      unusedOnly: {
        type: "boolean",
        default: false,
        label: "Only unused blocks",
        labelKey: "content_report.filter.unused_only.label",
        description: "Only the block types nobody has placed yet, the ones that could be retired.",
        descriptionKey: "content_report.filter.unused_only.description",
      },
    },
  },
  defaultRangeDays: 30,
  granularities: ["month", "quarter", "year"],
  cachePolicy: { dataset: "inventory", openPeriodTtlSeconds: BLOCK_USAGE_TTL },
  scope: {
    kind: "scoped",
    permission: "content_types.report",
    ownerNote:
      "The block TYPES are instance-wide, but the placements are entries, which carry an " +
      "organisation. A tenant sees where they have used a type; only a caller holding " +
      "`:all_orgs` sees the whole instance \u2014 and only that caller can decide a retirement, " +
      "because `Restrict` is refused by ANY organisation\u2019s placement. An :own grant is " +
      "refused rather than widened: a block belongs to the page, not to whoever dragged it there.",
  },
  columns: [
    {
      key: "blockTypeKey",
      label: "Block type",
      labelKey: "content_report.field.block_type",
      type: "text",
    },
    { key: "name", label: "Name", labelKey: "content_report.field.name", type: "text" },
    { key: "isActive", label: "Offered", labelKey: "content_report.field.offered", type: "text" },
    {
      key: "uses",
      label: "Placements",
      labelKey: "content_report.field.placements",
      type: "integer",
    },
    { key: "entries", label: "Entries", labelKey: "content_report.field.entries", type: "integer" },
    {
      key: "deletable",
      label: "Deletable",
      labelKey: "content_report.field.deletable",
      type: "text",
    },
  ],
  drillThrough: {
    keys: ["blockTypeKey"],
    measures: ["uses", "entries"],
    // 🔒 Distinct from the report's own, and it must be: the summary is a
    // count of placements, and the records are the PAGES of this instance.
    // Somebody deciding what to retire needs the count; reading the content
    // inventory is a different right.
    recordPermission: "content_types.view",
    columns: [
      { key: "entryId", label: "Entry", labelKey: "content_report.field.entry", type: "text" },
      { key: "title", label: "Title", labelKey: "content_report.field.title", type: "text" },
      { key: "slug", label: "Slug", labelKey: "content_report.field.slug", type: "text" },
      { key: "locale", label: "Locale", labelKey: "content_report.field.locale", type: "text" },
      { key: "status", label: "Status", labelKey: "content_report.field.status", type: "text" },
      {
        key: "blocks",
        label: "Placements",
        labelKey: "content_report.field.placements",
        type: "integer",
      },
    ],
    async run(ctx) {
      const page = await loadBlockUsageEntries({
        blockTypeKey: String(ctx.cell.blockTypeKey ?? ""),
        scope: ctx.scopeInput,
        skip: ctx.page.skip,
        take: ctx.page.take,
      });
      return {
        records: page.records.map((r) => ({ ...r })),
        total: page.entries,
        // Whichever figure was opened, recomputed over the whole set. The
        // engine compares it against the cell and refuses on a disagreement,
        // which is what stops the entry-grain page being served under a
        // placement-grain number.
        measure: ctx.measure === "uses" ? page.uses : page.entries,
      };
    },
  },
  async run(ctx) {
    const rows = await loadBlockUsage({ scope: ctx.scopeInput });
    const unusedOnly = ctx.filters.unusedOnly === true;
    const visible = unusedOnly ? rows.filter((r) => r.uses === 0) : rows;

    return {
      rows: visible.map((r) => ({
        blockTypeKey: r.blockTypeKey,
        name: r.name,
        isActive: r.isActive ? "offered" : "withdrawn",
        uses: r.uses,
        entries: r.entries,
        // Spelled out rather than left to be inferred from a zero: the whole
        // reason somebody reads this report is to learn which types they may
        // remove, and `Restrict` is what decides it.
        deletable: r.uses === 0 ? "yes" : "no",
      })),
      meta: {
        blockTypes: rows.length,
        unused: rows.filter((r) => r.uses === 0).length,
        deletion:
          "A type with any placement CANNOT be " +
          "deleted; the placements have to go first. A count of zero is the only row that means " +
          "\u201cremovable today\u201d.",
        window:
          "This report describes the composition as it stands and ignores the window. A block " +
          "placed two years ago and still on the page still blocks the deletion, so a windowed " +
          "count would answer a question nobody asked with a number somebody would act on.",
      },
    };
  },
});

export const catalogReports: ReportDefinition[] = [
  unsoldStock,
  unmetDemand,
  priceHistory,
  blockUsage,
];

/** Commerce's (M72 T72.2): stock, demand and prices are the shop's. */
export const shopCatalogReports: readonly ReportDefinition[] = [
  unsoldStock,
  unmetDemand,
  priceHistory,
];

/** Content's: which blocks the entries use is a question about content. */
export const blockUsageReports: readonly ReportDefinition[] = [blockUsage];
