import { prisma } from "../../database/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";
import { whereForOrg } from "../../services/authz/scope.js";
import type { ReportScopeInput } from "../../services/reports/types.js";

/**
 * The read side of the tax & sales reports (M29 T29.19). Loads SETTLED orders
 * (`paidAt` inside the window) with only the frozen snapshot columns the report
 * needs — plus the date of the latest refund event, so a refund can be
 * attributed to the period it was issued. No PII (name, email, VAT id) is
 * selected: the aggregate rows must never carry it (AC9).
 *
 * Narrowed by the acting organisation (M33 T33.5c). A tax report is the single
 * clearest case the milestone has: it returns no order rows at all, only sums —
 * and an unnarrowed sum silently added every other organisation's revenue to
 * the figure an accountant files.
 */
export interface ReportOrderRow {
  /** Which order it is: a mixed order is reported as several rows of one order (#1316). */
  id: string;
  paidAt: Date | null;
  /** The date the sale actually happened, when an operator recorded one. */
  effectiveAt: Date | null;
  currency: string;
  netCents: number;
  vatCents: number;
  totalCents: number;
  refundedCents: number;
  taxBreakdown: unknown;
  /**
   * NOT the stored snapshot: the seven values of it the report reads, in the
   * snapshot's own shape (see `loadSnapshotFacts`). Anything else a future
   * report needs from it has to be added to that projection first.
   */
  rulesSnapshot: unknown;
  /**
   * The refunds this order has issued, each with its own date and amount
   * (#963). Every outcome but FAILED, because a FAILED attempt released its
   * claim and is no longer part of `refundedCents` — the set is exactly
   * D50.15's `Σ SUCCEEDED + Σ held == refundedCents`.
   */
  refundAttempts: { claimedAt: Date; amountMinor: number; pastTotalMinor: number }[];
}

export async function loadPaidOrdersForReport(
  from: Date,
  to: Date,
  /**
   * The caller's reach (M43 T43.1e), as the shared helper's own inputs. The
   * predicate is built HERE rather than handed in: a repository that took a
   * ready-made fragment would be trusting its caller to have built it.
   */
  scope: ReportScopeInput,
): Promise<ReportOrderRow[]> {
  const orders = await prisma.order.findMany({
    where: {
      paidAt: { gte: from, lte: to },
      ...scope.recordWhere,
      ...whereForOrg(scope.orgScope, scope.organizationId),
    },
    select: {
      id: true,
      paidAt: true,
      effectiveAt: true,
      currency: true,
      netCents: true,
      vatCents: true,
      totalCents: true,
      refundedCents: true,
      taxBreakdown: true,
      // 🔴 Read from the refund ATTEMPTS, not from an `OrderEvent` (#963).
      //
      // Only the order workflow's `refund` transition writes that event; a
      // refund issued through a CLAIM writes none, so its money had no date and
      // was dropped from the report — understating refunds and therefore
      // overstating the tax owed. Both paths go through `refundOrderPayment`,
      // which writes the attempt inside the same locked transaction that
      // increments `refundedCents`, so this source cannot disagree with the
      // money. And it is one row per refund, so two refunds land in two periods.
      refundAttempts: {
        where: { outcome: { not: "FAILED" } },
        select: { claimedAt: true, amountMinor: true, pastTotalMinor: true },
        orderBy: { claimedAt: "asc" },
      },
    },
  });
  if (orders.length === 0) return [];

  const facts = await loadSnapshotFacts(orders.map((order) => order.id));
  return orders.map((order) => ({
    ...order,
    rulesSnapshot: snapshotFrom(facts.get(order.id)),
  }));
}

/**
 * The seven snapshot values the report reads, and nothing else (#11); and for
 * a mixed order, the same values of each of its supplies (#1316).
 *
 * The frozen `rules_snapshot` is a couple of kilobytes per order — currency,
 * money rules, the whole tax reasoning with its evidence and rates, pricing,
 * shipping — and `toReportOrder` reads seven values out of it. Selecting the
 * column whole shipped all of it and parsed it in Node: over a year of 6 000
 * orders, 80 of the load's 121 ms. Projected here it is 34 ms, and a forced
 * recompute of the VAT report goes from 142 ms to about 85.
 *
 * ## Why a second statement, and why it is keyed by id
 *
 * Prisma cannot select a path inside a JSON column, so the projection is raw
 * SQL — and raw SQL cannot take the scope's `where` fragment. Rebuilding the
 * narrowing in SQL would be a second statement of who may see which order,
 * kept in step with the first by hand. So the scoped read above decides the
 * set, and this one is keyed by the ids it returned: it can only ever describe
 * orders the caller was already allowed to read.
 *
 * `tax` is extracted once in the inner select and the fields are read from
 * that. Reading each field straight off `rules_snapshot` decompresses the whole
 * stored value once per field — seven times a row, which cost more than
 * shipping the column did.
 *
 * The snapshot is frozen at checkout and never rewritten, so two statements
 * cannot disagree about it. An id with no row here (an order removed between
 * the two reads) maps to an empty snapshot, which `toReportOrder` already
 * reads as "unknown" rather than failing the report.
 */
interface SnapshotFacts {
  id: string;
  countryCode: string | null;
  zoneKey: string | null;
  supplyKind: string | null;
  reverseCharge: string | null;
  treatmentKind: string | null;
  zeroRatedReason: string | null;
  customerGroupKey: string | null;
  /**
   * A mixed order's supplies (#1316), each cut down to the same values in the
   * same shape; null on every order taxed as one supply, which is nearly all.
   */
  supplies: unknown;
}

async function loadSnapshotFacts(ids: string[]): Promise<Map<string, SnapshotFacts>> {
  const rows = await prisma.$queryRaw<SnapshotFacts[]>(Prisma.sql`
    SELECT id,
           tax -> 'place' ->> 'countryCode'         AS "countryCode",
           tax -> 'zone' ->> 'key'                  AS "zoneKey",
           tax ->> 'supplyKind'                     AS "supplyKind",
           tax -> 'treatment' ->> 'reverseCharge'   AS "reverseCharge",
           tax -> 'treatment' ->> 'kind'            AS "treatmentKind",
           tax -> 'treatment' ->> 'zeroRatedReason' AS "zeroRatedReason",
           "customerGroupKey",
           CASE WHEN jsonb_typeof(supplies) = 'array' THEN (
             SELECT jsonb_agg(
                      jsonb_build_object(
                        'supplyKind', supply -> 'supplyKind',
                        'netMinor',   supply -> 'netMinor',
                        'taxMinor',   supply -> 'taxMinor',
                        'grossMinor', supply -> 'grossMinor',
                        'breakdown',  supply -> 'breakdown',
                        'tax', jsonb_build_object(
                          'place', jsonb_build_object(
                            'countryCode', supply -> 'tax' -> 'place' -> 'countryCode'),
                          'zone', jsonb_build_object('key', supply -> 'tax' -> 'zone' -> 'key'),
                          'treatment', jsonb_build_object(
                            'reverseCharge',   supply -> 'tax' -> 'treatment' -> 'reverseCharge',
                            'kind',            supply -> 'tax' -> 'treatment' -> 'kind',
                            'zeroRatedReason', supply -> 'tax' -> 'treatment' -> 'zeroRatedReason')))
                      ORDER BY position)
             FROM jsonb_array_elements(supplies) WITH ORDINALITY AS each(supply, position)
           ) END AS supplies
    FROM (
      SELECT id,
             rules_snapshot -> 'tax' AS tax,
             rules_snapshot -> 'supplies' AS supplies,
             rules_snapshot -> 'pricing' ->> 'customerGroupKey' AS "customerGroupKey"
      FROM orders
      WHERE id = ANY(${ids}::text[])
      OFFSET 0
    ) AS snapshot
  `);
  return new Map(rows.map((row) => [row.id, row]));
}

/** The facts back in the snapshot's own shape, so `toReportOrder` reads them unchanged. */
function snapshotFrom(facts: SnapshotFacts | undefined): unknown {
  if (!facts) return {};
  return {
    tax: {
      place: { countryCode: facts.countryCode },
      zone: { key: facts.zoneKey },
      ...(facts.supplyKind === null ? {} : { supplyKind: facts.supplyKind }),
      treatment: {
        reverseCharge: facts.reverseCharge === "true",
        ...(facts.treatmentKind === null ? {} : { kind: facts.treatmentKind }),
        zeroRatedReason: facts.zeroRatedReason,
      },
    },
    pricing: { customerGroupKey: facts.customerGroupKey },
    ...(Array.isArray(facts.supplies) ? { supplies: facts.supplies } : {}),
  };
}
