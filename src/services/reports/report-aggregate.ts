/**
 * Pure period-bucketing + aggregation for the tax & sales reports (M29 T29.19).
 *
 * Period bucketing lives in `./period.ts` — it is timezone- and calendar-aware
 * (#534), and this module simply passes the options through. DB-free and
 * deterministic so the maths is unit-testable in isolation. Every
 * figure comes from an order's FROZEN snapshot (never live rules), so re-running
 * a period after a rule change reproduces the same numbers (AC2). Money is
 * integer minor units throughout — never a float.
 */

import { periodKey, type Granularity, type PeriodOptions } from "./period.js";

export type { Granularity, PeriodOptions };

/** How an order's tax was treated — a reverse-charge / export / exempt sale is
 * reported in its OWN bucket with tax 0, never mixed into the taxable base (AC3). */
export type ReportBucket = "taxable" | "reverse_charge" | "export" | "exempt";

export interface ReportComponent {
  key: string;
  label: string;
  percent: number;
  amountMinor: number;
}

/** One settled order, flattened from its snapshot for reporting. */
export interface ReportOrder {
  /**
   * Which order this row is, or is a part of (#1316). A mixed order arrives as
   * one row per supply, and a group that holds two of its parts has still seen
   * one order. Absent on a row that is a whole order, which counts as one.
   */
  orderRef?: string;
  /** When the money settled (`paidAt`) — the period the sale falls in. */
  at: Date;
  currency: string;
  netMinor: number;
  taxMinor: number;
  grossMinor: number;
  jurisdiction: string; // ISO country, or "unknown"
  zoneKey: string | null;
  bucket: ReportBucket;
  supplyKind: string; // PHYSICAL | DIGITAL | SERVICE
  customerGroupKey: string | null;
  components: ReportComponent[];
  /** Cumulative refunded amount — `Order.refundedCents`, a running total. */
  refundedMinor: number;
  /**
   * Every refund this order has issued, each with its OWN date and amount
   * (#963).
   *
   * Was a single `refundAt: Date | null`, derived from the latest `OrderEvent`
   * of type `refunded` — a shape with two defects at once. Only the order
   * workflow's `refund` transition writes that event, so a refund issued
   * through a CLAIM had no date and was dropped from the report entirely,
   * understating the refunded figure and therefore overstating the tax owed.
   * And a single date cannot place two refunds in two periods, which is the
   * limitation `reconcile` used to document.
   *
   * The source is now `OrderRefundAttempt`, which both refund paths write
   * inside the same locked transaction that increments `refundedCents` — so
   * the dates and the money cannot disagree by construction, where an
   * `OrderEvent` written by one of the two paths would have been a second
   * writer of one fact.
   */
  refunds: ReportRefund[];
  /**
   * The part of `refundedMinor` no attempt accounts for (#963 AC5).
   *
   * Zero for every order refunded since `OrderRefundAttempt` existed, because
   * `Σ SUCCEEDED + Σ held == refundedCents` is an invariant the refund path
   * holds under the order's row lock (D50.15). It is non-zero for an order
   * refunded BEFORE the table existed, and for any hand-edited row — money that
   * came back on a date the system cannot name.
   *
   * 🔴 It is carried rather than discarded because the alternative is what the
   * old shape did: an undatable refund contributed nothing to any period and
   * nothing said so. An absence in a VAT return is not a small error, it is an
   * invisible one.
   */
  undatedRefundedMinor: number;
  /**
   * The credit notes issued against this sale, each in its OWN period (M40
   * T40.3d).
   *
   * Present only on the document-derived source. `refunds` above is the order
   * source's per-refund history and carries a date and an amount; a credit note
   * carries more — its own tax and its own component split, so the tax report
   * can net PER RATE rather than per total. A note issued in a later period
   * than its invoice belongs to the LATER one. Attributing it to the invoice's
   * period would silently restate a closed period, which is the mistake an
   * accountant checks for first.
   *
   * When this is present it REPLACES the single refund above, so the two can
   * never double-count.
   */
  credits?: ReportCredit[];
}

/**
 * One supply's share of a mixed order (#1316): where it was taxed, how, and how
 * much of the order it is. Read from the order's frozen `supplies`.
 */
export interface ReportSupplyShare {
  supplyKind: string;
  jurisdiction: string;
  zoneKey: string | null;
  bucket: ReportBucket;
  netMinor: number;
  taxMinor: number;
  grossMinor: number;
  components: ReportComponent[];
}

/** `amount` shared by `weights` in whole minor units, the remainder to the largest fractions. */
function allocate(amount: number, weights: number[]): number[] {
  const total = weights.reduce((sum, weight) => sum + Math.max(0, weight), 0);
  if (total === 0 || amount === 0) return weights.map(() => 0);
  const exact = weights.map((weight) => (amount * Math.max(0, weight)) / total);
  const parts = exact.map((value) => Math.floor(value));
  let left = amount - parts.reduce((sum, part) => sum + part, 0);
  const byFraction = exact
    .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((a, b) => b.fraction - a.fraction || a.index - b.index);
  for (const { index } of byFraction) {
    if (left <= 0) break;
    parts[index]! += 1;
    left -= 1;
  }
  return parts;
}

/**
 * A mixed order as one row per supply it was taxed as (#1316).
 *
 * A bag exported and a download taxed at home are one order and two supplies:
 * the tax report owes each its own jurisdiction and bucket, and the sales
 * report its own supply kind. The order's figures are replaced by each share's
 * own, which the order froze when it was placed.
 *
 * What the order did NOT freeze per supply is what came later. A refund is an
 * amount against the order, so it is shared by what each supply was worth; a
 * credit note's tax is shared by the tax each supply carried, so none of it
 * lands on a supply that was never taxed.
 *
 * Shares that do not add up to the row's own figures are not believed, and the
 * row stays whole: a document that is not the whole order is the case.
 */
export function splitBySupply(order: ReportOrder, shares: ReportSupplyShare[]): ReportOrder[] {
  if (shares.length < 2) return [order];
  const sum = (pick: (share: ReportSupplyShare) => number) =>
    shares.reduce((total, share) => total + pick(share), 0);
  if (
    sum((share) => share.netMinor) !== order.netMinor ||
    sum((share) => share.taxMinor) !== order.taxMinor ||
    sum((share) => share.grossMinor) !== order.grossMinor
  ) {
    return [order];
  }

  const byGross = shares.map((share) => share.grossMinor);
  const byTax = shares.map((share) => share.taxMinor);
  const refunded = allocate(order.refundedMinor, byGross);
  const undated = allocate(order.undatedRefundedMinor, byGross);
  const refunds = order.refunds.map((refund) => allocate(refund.amountMinor, byGross));
  const credits = order.credits?.map((credit) => ({
    net: allocate(
      credit.netMinor,
      byGross.map((gross, index) => gross - byTax[index]!),
    ),
    tax: allocate(credit.taxMinor, byTax),
    components: credit.components.map((component) => allocate(component.amountMinor, byTax)),
  }));

  return shares.map((share, index) => ({
    ...order,
    netMinor: share.netMinor,
    taxMinor: share.taxMinor,
    grossMinor: share.grossMinor,
    jurisdiction: share.jurisdiction,
    zoneKey: share.zoneKey,
    bucket: share.bucket,
    supplyKind: share.supplyKind,
    components: share.bucket === "taxable" ? share.components : [],
    refundedMinor: refunded[index]!,
    undatedRefundedMinor: undated[index]!,
    refunds: order.refunds.map((refund, at) => ({
      at: refund.at,
      amountMinor: refunds[at]![index]!,
    })),
    ...(order.credits && credits
      ? {
          credits: order.credits.map((credit, at) => {
            const netMinor = credits[at]!.net[index]!;
            const taxMinor = credits[at]!.tax[index]!;
            return {
              at: credit.at,
              netMinor,
              taxMinor,
              grossMinor: netMinor + taxMinor,
              components: credit.components.map((component, c) => ({
                ...component,
                amountMinor: credits[at]!.components[c]![index]!,
              })),
            };
          }),
        }
      : {}),
  }));
}

/** One refund, with the date it was issued (#963). */
export interface ReportRefund {
  /** `OrderRefundAttempt.claimedAt` — when the money was committed against the order. */
  at: Date;
  amountMinor: number;
}

/** One credit note, as the report sees it (M40 T40.3d). */
export interface ReportCredit {
  /** The note's own effective date — never its parent invoice's. */
  at: Date;
  netMinor: number;
  taxMinor: number;
  grossMinor: number;
  /** The credited tax by component, so netting is per RATE and not per total. */
  components: ReportComponent[];
}

export interface TaxReportGroup {
  period: string;
  jurisdiction: string;
  bucket: ReportBucket;
  currency: string;
  netMinor: number;
  taxMinor: number;
  grossMinor: number;
  refundedMinor: number;
  orders: number;
  /** The tax split by component (empty for a non-taxable bucket). */
  components: ReportComponent[];
  /**
   * The CREDITED tax by component, in this period (M40 T40.3d).
   *
   * Kept beside `components` rather than subtracted from it, deliberately. A
   * VAT return wants both figures — what was charged and what was given back —
   * and a single netted number cannot be taken apart again. Netting is the
   * reader's subtraction, and `components − creditedComponents` is it.
   */
  creditedComponents: ReportComponent[];
}

/** What one currency came to over the whole report. A type, so that it is a row of `meta` too. */
export type ReportCurrencyTotals = {
  currency: string;
  netMinor: number;
  taxMinor: number;
  grossMinor: number;
  refundedMinor: number;
  /**
   * Refunded money no period can be given (#963 AC5). Reported rather than
   * dropped: a figure of 0 means "every refund is dated", and anything else is
   * a number an accountant can act on.
   */
  undatedRefundedMinor: number;
};

type TotalFigure = Exclude<keyof ReportCurrencyTotals, "currency">;

/**
 * The report's one total, when it has one: every figure is null once two
 * currencies settled in the window, because their sum is in neither. The
 * figures are then in `totalsByCurrency`, and only there.
 */
export type ReportTotals = { currency: string | null } & Record<TotalFigure, number | null>;

/** The totals of a report, kept apart by currency from the first amount on. */
class Totals {
  private readonly byCurrency = new Map<string, ReportCurrencyTotals>();

  of(currency: string): ReportCurrencyTotals {
    let totals = this.byCurrency.get(currency);
    if (!totals) {
      totals = {
        currency,
        netMinor: 0,
        taxMinor: 0,
        grossMinor: 0,
        refundedMinor: 0,
        undatedRefundedMinor: 0,
      };
      this.byCurrency.set(currency, totals);
    }
    return totals;
  }

  /** Both forms, by currency code: a report with no orders came to nothing at all. */
  result(): { totals: ReportTotals; totalsByCurrency: ReportCurrencyTotals[] } {
    const totalsByCurrency = [...this.byCurrency.values()].sort((a, b) =>
      a.currency.localeCompare(b.currency),
    );
    const none = totalsByCurrency.length === 0 ? 0 : null;
    return {
      totals:
        totalsByCurrency.length === 1
          ? { ...totalsByCurrency[0]! }
          : {
              currency: null,
              netMinor: none,
              taxMinor: none,
              grossMinor: none,
              refundedMinor: none,
              undatedRefundedMinor: none,
            },
      totalsByCurrency,
    };
  }
}

export interface TaxReport {
  groups: TaxReportGroup[];
  totals: ReportTotals;
  totalsByCurrency: ReportCurrencyTotals[];
}

/**
 * The dated refunds of an order, from whichever source it came (#963).
 *
 * `credits` is the document source's per-note history and REPLACES the order
 * source's list wherever it is present, so the two can never both be counted.
 * One function rather than the same `??` written at each aggregator: the two
 * reports must agree about which period a refund falls in, and a precedence
 * rule spelled twice is one that eventually is not.
 */
function refundsOf(o: ReportOrder): ReportRefund[] {
  if (o.credits) {
    return o.credits.map((credit) => ({ at: credit.at, amountMinor: credit.grossMinor }));
  }
  return o.refunds;
}

/**
 * Whether a row is the first of its order a group has seen (#1316): two
 * supplies of one order in one group are one order there.
 */
function countedOnce(): (group: object, o: ReportOrder) => boolean {
  const seen = new Map<object, Set<string>>();
  return (group, o) => {
    if (o.orderRef === undefined) return true;
    const refs = seen.get(group) ?? new Set<string>();
    seen.set(group, refs);
    if (refs.has(o.orderRef)) return false;
    refs.add(o.orderRef);
    return true;
  };
}

function mergeComponents(into: ReportComponent[], from: ReportComponent[]): void {
  for (const c of from) {
    const existing = into.find((x) => x.key === c.key && x.percent === c.percent);
    if (existing) existing.amountMinor += c.amountMinor;
    else into.push({ ...c });
  }
}

/**
 * Aggregate settled orders into per-(period, jurisdiction, bucket, currency)
 * groups. Tax is measured in the period the order settled; a refund is
 * attributed to the period it was ISSUED (AC4), as a `refundedMinor` reduction —
 * so a later refund lowers that later period while the annual total reconciles.
 */
export function buildTaxReport(
  orders: ReportOrder[],
  granularity: Granularity,
  options: PeriodOptions,
): TaxReport {
  const groups = new Map<string, TaxReportGroup>();
  const allTotals = new Totals();

  const groupFor = (period: string, o: ReportOrder): TaxReportGroup => {
    const id = `${period}|${o.jurisdiction}|${o.bucket}|${o.currency}`;
    let g = groups.get(id);
    if (!g) {
      g = {
        period,
        jurisdiction: o.jurisdiction,
        bucket: o.bucket,
        currency: o.currency,
        netMinor: 0,
        taxMinor: 0,
        grossMinor: 0,
        refundedMinor: 0,
        orders: 0,
        components: [],
        creditedComponents: [],
      };
      groups.set(id, g);
    }
    return g;
  };

  const counted = countedOnce();
  for (const o of orders) {
    const totals = allTotals.of(o.currency);
    const g = groupFor(periodKey(o.at, granularity, options), o);
    g.netMinor += o.netMinor;
    g.taxMinor += o.taxMinor;
    g.grossMinor += o.grossMinor;
    if (counted(g, o)) g.orders += 1;
    mergeComponents(g.components, o.components);
    totals.netMinor += o.netMinor;
    totals.taxMinor += o.taxMinor;
    totals.grossMinor += o.grossMinor;

    // Credits land in the period they were ISSUED, against the same
    // jurisdiction and bucket. The document source supplies one entry per credit
    // note; the order source can only supply a single aggregate, so the two are
    // handled by the same accumulation and never both.
    const credits: ReportCredit[] =
      o.credits ??
      o.refunds.map((refund) => ({
        at: refund.at,
        netMinor: 0,
        taxMinor: 0,
        grossMinor: refund.amountMinor,
        components: [],
      }));
    // 🔴 Reported, never dropped (#963 AC5). This is the money the old shape
    // discarded in silence — a refund with no date contributed to no period and
    // nothing said it existed.
    totals.undatedRefundedMinor += o.undatedRefundedMinor;
    for (const credit of credits) {
      if (credit.grossMinor === 0) continue;
      const rg = groupFor(periodKey(credit.at, granularity, options), o);
      rg.refundedMinor += credit.grossMinor;
      totals.refundedMinor += credit.grossMinor;
      // Per RATE, so each rate balances independently (M40 T40.3d AC3). The
      // components are subtracted from the credit's own period, which is what
      // makes a cross-period note leave the earlier period untouched.
      mergeComponents(
        rg.creditedComponents,
        credit.components.map((component) => ({ ...component })),
      );
    }
  }

  const sorted = [...groups.values()].sort(
    (a, b) =>
      a.period.localeCompare(b.period) ||
      a.jurisdiction.localeCompare(b.jurisdiction) ||
      a.bucket.localeCompare(b.bucket) ||
      a.currency.localeCompare(b.currency),
  );
  return { groups: sorted, ...allTotals.result() };
}

export interface SalesReportRow {
  period: string;
  currency: string;
  customerGroup: string;
  supplyKind: string;
  netMinor: number;
  taxMinor: number;
  grossMinor: number;
  refundedMinor: number;
  orders: number;
}

export interface SalesReport {
  rows: SalesReportRow[];
  totals: ReportTotals;
  totalsByCurrency: ReportCurrencyTotals[];
}

/** Aggregate settled orders by period × currency × customer group × supply kind. */
export function buildSalesReport(
  orders: ReportOrder[],
  granularity: Granularity,
  options: PeriodOptions,
): SalesReport {
  const rows = new Map<string, SalesReportRow>();
  const allTotals = new Totals();

  const rowFor = (period: string, o: ReportOrder): SalesReportRow => {
    const group = o.customerGroupKey ?? "none";
    const id = `${period}|${o.currency}|${group}|${o.supplyKind}`;
    let r = rows.get(id);
    if (!r) {
      r = {
        period,
        currency: o.currency,
        customerGroup: group,
        supplyKind: o.supplyKind,
        netMinor: 0,
        taxMinor: 0,
        grossMinor: 0,
        refundedMinor: 0,
        orders: 0,
      };
      rows.set(id, r);
    }
    return r;
  };

  const counted = countedOnce();
  for (const o of orders) {
    const totals = allTotals.of(o.currency);
    const r = rowFor(periodKey(o.at, granularity, options), o);
    r.netMinor += o.netMinor;
    r.taxMinor += o.taxMinor;
    r.grossMinor += o.grossMinor;
    if (counted(r, o)) r.orders += 1;
    totals.netMinor += o.netMinor;
    totals.taxMinor += o.taxMinor;
    totals.grossMinor += o.grossMinor;
    // Each refund in the period it was ISSUED — the same rule, the same source
    // and now the same PRECEDENCE the tax report uses, so the two reconcile
    // (#963). The document source's `credits` replace the order source's list
    // here exactly as they do there; before this the sales report read only the
    // order shape, so a document-sourced run put every credit note in the
    // period of the LAST one.
    for (const refund of refundsOf(o)) {
      if (refund.amountMinor === 0) continue;
      rowFor(periodKey(refund.at, granularity, options), o).refundedMinor += refund.amountMinor;
      totals.refundedMinor += refund.amountMinor;
    }
    totals.undatedRefundedMinor += o.undatedRefundedMinor;
  }

  const sorted = [...rows.values()].sort(
    (a, b) =>
      a.period.localeCompare(b.period) ||
      a.currency.localeCompare(b.currency) ||
      a.customerGroup.localeCompare(b.customerGroup) ||
      a.supplyKind.localeCompare(b.supplyKind),
  );
  return { rows: sorted, ...allTotals.result() };
}
