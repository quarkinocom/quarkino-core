import {
  loadPaidOrdersForReport,
  type ReportOrderRow,
} from "../../repositories/reports/report.repository.js";
import type { ReportScopeInput } from "./types.js";
import {
  buildSalesReport,
  buildTaxReport,
  type Granularity,
  splitBySupply,
  type ReportOrder,
  type SalesReport,
  type TaxReport,
} from "./report-aggregate.js";
import type { PeriodOptions } from "./period.js";
import {
  bucketOf,
  readComponents,
  supplySharesOf,
  type TaxSnapshotFacts,
} from "./supply-shares.js";
import { resolvedReportPeriodOptions } from "../settings/report-settings.js";
import { loadDocumentsForReport, reconcile } from "./document-report.service.js";
import { resolveSettingValue } from "../settings/setting-resolution.js";

/**
 * Assembles the tax & sales reports (M29 T29.19) from settled orders' FROZEN
 * snapshots — never from live rules, so a report is stable once its period has
 * passed (AC2). The heavy lifting (bucketing, summing) is the pure aggregator;
 * this layer only reads rows and maps each snapshot to a {@link ReportOrder}.
 */

export interface ReportQuery {
  from: Date;
  to: Date;
  granularity: Granularity;
  /**
   * The zone and calendar the periods are grouped in (#534). Optional — but a
   * caller with no opinion now gets the INSTANCE's resolved answer, not a UTC
   * Gregorian pin (T62.2, #405): the omitted-period default used to be
   * `UTC_GREGORIAN`, which is how the dashboard's monthly tax widget came to
   * group in UTC Gregorian months while the report API grouped the same rows
   * in the shop's zone and calendar. On an unconfigured instance the resolved
   * answer IS UTC Gregorian, so nothing shifts; on a configured one, a caller
   * that forgot to decide follows the instance instead of silently pinning.
   */
  period?: PeriodOptions;
  /**
   * The acting organisation (M33 T33.5c). Required, not optional with a root
   * fallback: a report that silently defaulted to the instance would be a
   * cross-organisation total that looks exactly like a correct one.
   */
  organizationId: string;
  /**
   * The caller's own resolved reach (M43 T43.1e), when there is one.
   *
   * The report ENGINE resolves the scope through the shared `scopedQuery` and
   * passes the helper's inputs down; this is what an `:all_orgs` grant travels
   * on. The dashboard widget has no grants in hand and passes `organizationId`
   * alone, which means the acting organisation and nothing wider.
   */
  scope?: ReportScopeInput;
}

interface RulesSnapshotShape {
  tax?: TaxSnapshotFacts;
  pricing?: { customerGroupKey?: string | null };
}

/**
 * An order as the reports read it: one row, or one per supply for an order
 * taxed as more than one (#1316).
 */
export function toReportOrders(row: ReportOrderRow): ReportOrder[] {
  return splitBySupply(toReportOrder(row), supplySharesOf(row.rulesSnapshot));
}

export function toReportOrder(row: ReportOrderRow): ReportOrder {
  const snapshot = (row.rulesSnapshot ?? {}) as RulesSnapshotShape;
  const tax = snapshot.tax;
  const bucket = bucketOf(tax, row.vatCents);
  return {
    orderRef: row.id,
    // The date the sale HAPPENED, where an operator recorded one (M39 T39.1h
    // AC5). A sale agreed on 31 August and entered on 2 September belongs to
    // August, and a report that says otherwise disagrees with the paperwork it
    // is meant to support. Null on every order nobody backdated, which is all
    // of them until an operator says so.
    at: row.effectiveAt ?? row.paidAt ?? new Date(0),
    currency: row.currency,
    netMinor: row.netCents,
    taxMinor: row.vatCents,
    grossMinor: row.totalCents,
    jurisdiction: tax?.place?.countryCode ?? "unknown",
    zoneKey: tax?.zone?.key ?? null,
    bucket,
    supplyKind: tax?.supplyKind ?? "PHYSICAL",
    customerGroupKey: snapshot.pricing?.customerGroupKey ?? null,
    components: bucket === "taxable" ? readComponents(row.taxBreakdown) : [],
    // Less what was held past the total (#79): it was no sale, so its return is
    // none either.
    refundedMinor:
      row.refundedCents - row.refundAttempts.reduce((sum, a) => sum + a.pastTotalMinor, 0),
    refunds: row.refundAttempts.map((attempt) => ({
      at: attempt.claimedAt,
      amountMinor: attempt.amountMinor - attempt.pastTotalMinor,
    })),
    // 🔴 What the attempts cannot account for (#963 AC5). Zero for every order
    // refunded since `OrderRefundAttempt` existed — the refund path holds
    // `Σ SUCCEEDED + Σ held == refundedCents` under the order's row lock
    // (D50.15) — and non-zero for an order refunded before it, or a row edited
    // by hand. Clamped at zero: a NEGATIVE difference would mean the attempts
    // claim more than the order records, which is not "undated money" and must
    // not be reported as if it were.
    undatedRefundedMinor: Math.max(
      0,
      row.refundedCents - row.refundAttempts.reduce((sum, a) => sum + a.amountMinor, 0),
    ),
  };
}

/**
 * The ORDER-derived source (M29 T29.19).
 *
 * Kept alongside the document source through the transition, and the reason is
 * T40.2e's: switching a tax report's source without proving the two agree is how
 * a filing goes wrong. `reconcileSources` is what proves it. This path is
 * removed only after a clean reconciliation in production, deliberately as a
 * separate change — removing it in the same commit as the switch would remove
 * the ability to compare.
 */
export async function loadOrders(query: ReportQuery): Promise<ReportOrder[]> {
  const scope: ReportScopeInput = query.scope ?? {
    organizationId: query.organizationId,
    orgScope: "own_org",
    recordWhere: {},
  };
  const rows = await loadPaidOrdersForReport(query.from, query.to, scope);
  return rows.flatMap(toReportOrders);
}

/**
 * Where the figures come from.
 *
 * `documents` is where this is going: the document is what was ISSUED and what
 * the customer holds, so it is what a return should be computed from. `orders`
 * is the pre-M40 path.
 *
 * ## Why the default is still `orders`
 *
 * Because switching a tax report's source before proving the two agree is how a
 * filing goes wrong, and on an instance that has not run T40.2d's backfill the
 * document source is legitimately EMPTY — flipping the default at deploy time
 * would turn a working report into a blank one without anybody choosing that.
 *
 * So the source is a SETTING. The sequence an instance follows is: run the
 * backfill, read its insufficiency report, run `reconcileSources` over a closed
 * period, and only then flip. Configuration rather than a deploy, and an owner
 * decision rather than ours.
 */
export type ReportSource = "documents" | "orders";

export const REPORT_SOURCE_KEY = "report_source";

/** The configured source, defaulting to the pre-M40 behaviour. */
export async function configuredReportSource(): Promise<ReportSource> {
  const setting = await resolveSettingValue(REPORT_SOURCE_KEY);
  return setting === "documents" ? "documents" : "orders";
}

async function loadEntries(query: ReportQuery, source: ReportSource): Promise<ReportOrder[]> {
  if (source === "orders") return loadOrders(query);
  return loadDocumentsForReport(query.from, query.to, query.organizationId);
}

export async function taxReport(query: ReportQuery, source?: ReportSource): Promise<TaxReport> {
  return buildTaxReport(
    await loadEntries(query, source ?? (await configuredReportSource())),
    query.granularity,
    query.period ?? (await resolvedReportPeriodOptions()),
  );
}

export async function salesReport(query: ReportQuery, source?: ReportSource): Promise<SalesReport> {
  return buildSalesReport(
    await loadEntries(query, source ?? (await configuredReportSource())),
    query.granularity,
    query.period ?? (await resolvedReportPeriodOptions()),
  );
}

/** Runs both sources over one period and reports every difference (T40.2e AC2). */
export async function reconcileSources(query: ReportQuery) {
  const [documents, orders] = await Promise.all([
    loadEntries(query, "documents"),
    loadEntries(query, "orders"),
  ]);
  return reconcile(documents, orders);
}
