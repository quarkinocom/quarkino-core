import { prisma } from "../../database/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";
import { sqlForOrg, whereForOrg } from "../../services/authz/scope.js";
import type { ReportScopeInput } from "../../services/reports/types.js";

/**
 * The read side of the commerce reports (M43 T43.2a, T43.2f).
 *
 * ## Why best sellers is raw SQL and revenue over time is not
 *
 * Best sellers GROUPS BY PRODUCT. Postgres can do that in one pass, the plan is
 * inspectable for T43.2g's budget, and pulling every order line of a quarter
 * into Node to group it would be the N+1's slower cousin.
 *
 * Revenue over time groups by PERIOD, and a period is calendar arithmetic:
 * Postgres has no Persian calendar, so `date_trunc` cannot express what D43.1
 * requires. The rows come back and `period.ts` buckets them — the same way the
 * tax report has always worked, which is also what makes the two reconcile
 * exactly rather than approximately.
 */

/** Everything that narrows the population, shared by the summary and the drill. */
export interface BestSellerFilterInput {
  from: Date;
  to: Date;
  /** The caller's reach; the predicate is built HERE, from the shared helper. */
  scope: ReportScopeInput;
  categoryTermId?: string;
  brandTermId?: string;
  minUnitPriceMinor?: number;
  maxUnitPriceMinor?: number;
  customerGroupKey?: string;
}

export interface BestSellerQuery extends BestSellerFilterInput {
  measure: "revenue" | "units";
  limit: number;
}

export interface BestSellerRow {
  entryId: string;
  title: string;
  currency: string;
  /** Units sold LESS accepted returned units, never below zero (M55 T55.7 AC1). */
  units: number;
  /** Units sold, before returns — kept so the two figures are comparable (AC2). */
  unitsGross: number;
  /** Accepted returned units against lines sold in this window (AC3, AC4). */
  unitsReturned: number;
  netMinor: number;
  taxMinor: number;
  orders: number;
  /** Lines whose frozen net was never written (pre-M29 T29.14 orders). */
  linesWithoutNet: number;
}

/** `bigint` from Postgres arrives as a JS BigInt through the pg adapter. */
function toNumber(value: unknown): number {
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "number") return value;
  return Number(value ?? 0);
}

/**
 * Units and revenue per (product, currency) over the window.
 *
 * Grouped by CURRENCY as well as product, on the sales report's own precedent:
 * figures are reported per transaction currency and never converted, so a
 * product sold in two currencies is two rows rather than one number that is
 * the sum of two different things.
 *
 * The title comes from the most recent line rather than the catalogue, so a
 * report of last March reads as last March's shop did — the same reason every
 * money figure here is the line's frozen one.
 */
/**
 * The predicate every best-seller read shares — the summary's and the
 * drill-through's alike (M59 T59.2).
 *
 * Extracted rather than written twice, and that is the whole point: a
 * drill-through is "the metric's own query with the cell's grouping keys
 * applied as filters", so the moment the two predicates are separate texts they
 * can drift, and a drilled cell would quietly answer over a different
 * population than the number it was opened from. The engine would then refuse
 * every such drill-through — correctly, and for a reason nobody could find.
 */
function bestSellerFilters(query: BestSellerFilterInput): Prisma.Sql[] {
  const filters: Prisma.Sql[] = [
    Prisma.sql`o.paid_at BETWEEN ${query.from} AND ${query.to}`,
    Prisma.sql`o.cancelled_at IS NULL`,
    Prisma.sql`ol.product_entry_id IS NOT NULL`,
    // The shared helper, qualified against the `o` alias — `sqlForOrg`'s
    // default column is bare `"organization_id"`, which is ambiguous the
    // moment a report joins two tables that both have one.
    sqlForOrg(query.scope.orgScope, query.scope.organizationId, Prisma.raw('o."organization_id"')),
  ];
  if (query.minUnitPriceMinor !== undefined) {
    filters.push(Prisma.sql`ol.unit_price_cents >= ${query.minUnitPriceMinor}`);
  }
  if (query.maxUnitPriceMinor !== undefined) {
    filters.push(Prisma.sql`ol.unit_price_cents <= ${query.maxUnitPriceMinor}`);
  }
  if (query.customerGroupKey !== undefined) {
    filters.push(
      Prisma.sql`o.rules_snapshot -> 'pricing' ->> 'customerGroupKey' = ${query.customerGroupKey}`,
    );
  }
  // Category and brand are both taxonomy terms here — a brand IS a vocabulary
  // in this data model — so they are the same predicate twice, ANDed. Two
  // filters rather than one, because narrowing to a category and narrowing to a
  // brand are different questions an operator asks together.
  for (const termId of [query.categoryTermId, query.brandTermId]) {
    if (termId === undefined) continue;
    filters.push(
      Prisma.sql`EXISTS (SELECT 1 FROM entry_terms et
                         WHERE et.entry_id = ol.product_entry_id AND et.term_id = ${termId})`,
    );
  }
  return filters;
}

export async function loadBestSellers(query: BestSellerQuery): Promise<BestSellerRow[]> {
  const filters = bestSellerFilters(query);
  /**
   * Accepted returned units, per order LINE (M55 T55.7).
   *
   * Joined on the line rather than counted in its own window, which is D-8's
   * cohort (b) and the whole point of AC3: a return is subtracted from the
   * window the unit was SOLD in, so a claim accepted today against a two-year-old
   * order does not suppress a product that sold well this month. Nothing here
   * looks at when the claim was raised.
   *
   * `outcome = 'ACCEPTED'` is the same filter `returns_by_product` uses for its
   * `units_accepted`, deliberately: a claim that was raised and refused is not a
   * returned unit, and two reports disagreeing about what "returned" means is
   * how an operator ends up with two right answers.
   */
  const returned = Prisma.sql`
    LEFT JOIN (
      SELECT ci.order_line_id, SUM(ci.accepted_qty) AS returned_qty
        FROM claim_items ci
       WHERE ci.outcome = 'ACCEPTED'
       GROUP BY ci.order_line_id
    ) ret ON ret.order_line_id = ol.id`;
  // Floored at zero: accepting more units back than were sold is a data fault,
  // and a negative contribution would silently subtract from the product's other
  // orders rather than showing up as the nonsense it is.
  const netUnits = Prisma.sql`GREATEST(SUM(ol.quantity) - COALESCE(SUM(ret.returned_qty), 0), 0)`;
  // The ranking is over the NET figure (AC2). A product whose entire run came
  // back must not still lead the list.
  //
  // By revenue it is a place WITHIN a currency: first of each, then second of
  // each. Compared across them, a currency with small units would fill the list.
  const place = Prisma.sql`ROW_NUMBER() OVER (
    PARTITION BY o.currency ORDER BY COALESCE(SUM(ol.net_cents), 0) DESC, ${netUnits} DESC)`;
  const order =
    query.measure === "units"
      ? Prisma.sql`${netUnits} DESC, ${place}, o.currency`
      : Prisma.sql`${place}, o.currency`;

  const rows = await prisma.$queryRaw<
    {
      entryId: string;
      title: string | null;
      currency: string;
      units: bigint | number;
      unitsGross: bigint | number;
      unitsReturned: bigint | number;
      netMinor: bigint | number;
      taxMinor: bigint | number;
      orders: bigint | number;
      linesWithoutNet: bigint | number;
    }[]
  >(Prisma.sql`
    SELECT ol.product_entry_id AS "entryId",
           (array_agg(ol.title ORDER BY o.paid_at DESC))[1] AS "title",
           o.currency AS "currency",
           ${netUnits} AS "units",
           SUM(ol.quantity) AS "unitsGross",
           COALESCE(SUM(ret.returned_qty), 0) AS "unitsReturned",
           COALESCE(SUM(ol.net_cents), 0) AS "netMinor",
           COALESCE(SUM(ol.tax_cents), 0) AS "taxMinor",
           COUNT(DISTINCT ol.order_id) AS "orders",
           COUNT(*) FILTER (WHERE ol.net_cents IS NULL) AS "linesWithoutNet"
      FROM order_lines ol
      JOIN orders o ON o.id = ol.order_id
      ${returned}
     WHERE ${Prisma.join(filters, " AND ")}
     GROUP BY ol.product_entry_id, o.currency
     ORDER BY ${order}
     LIMIT ${query.limit}
  `);

  return rows.map((r) => ({
    entryId: r.entryId,
    title: r.title ?? "",
    currency: r.currency,
    units: toNumber(r.units),
    unitsGross: toNumber(r.unitsGross),
    unitsReturned: toNumber(r.unitsReturned),
    netMinor: toNumber(r.netMinor),
    taxMinor: toNumber(r.taxMinor),
    orders: toNumber(r.orders),
    linesWithoutNet: toNumber(r.linesWithoutNet),
  }));
}

/** One settled order, with the columns the revenue decomposition needs. */
export interface RevenueOrderRow {
  paidAt: Date | null;
  currency: string;
  subtotalCents: number;
  shippingCents: number;
  discountCents: number;
  totalCents: number;
  netCents: number;
  vatCents: number;
  refundedCents: number;
  /** Every refund but a released one — see `report.repository.ts` (#963). */
  refundAttempts: { claimedAt: Date; amountMinor: number; pastTotalMinor: number }[];
}

/**
 * Settled orders with their money columns, for revenue over time.
 *
 * A separate read from the tax report's rather than a widened shared one: the
 * two want different columns, and the tax report's select carries a promise
 * (no PII, only what the aggregate needs) that is easier to keep when it is
 * not also serving somebody else.
 */
export function loadOrdersForRevenue(
  from: Date,
  to: Date,
  scope: ReportScopeInput,
): Promise<RevenueOrderRow[]> {
  return prisma.order.findMany({
    where: {
      paidAt: { gte: from, lte: to },
      cancelledAt: null,
      ...scope.recordWhere,
      ...whereForOrg(scope.orgScope, scope.organizationId),
    },
    select: {
      paidAt: true,
      currency: true,
      subtotalCents: true,
      shippingCents: true,
      discountCents: true,
      totalCents: true,
      netCents: true,
      vatCents: true,
      refundedCents: true,
      // 🔴 One row per refund, from the attempts rather than from an
      // `OrderEvent` (#963) — the same source and the same rule the tax report
      // applies, so the two reconcile. An `OrderEvent` is written by the order
      // workflow's transition alone, so a claim-issued refund had no date here
      // either.
      refundAttempts: {
        where: { outcome: { not: "FAILED" } },
        select: { claimedAt: true, amountMinor: true, pastTotalMinor: true },
        orderBy: { claimedAt: "asc" },
      },
    },
  });
}

/** One order behind a best-sellers cell (M59 T59.2). */
export interface BestSellerOrderRow {
  orderId: string;
  orderNumber: string;
  email: string | null;
  phone: string | null;
  paidAt: Date | null;
  currency: string;
  units: number;
  netMinor: number;
}

export interface BestSellerDrillQuery extends BestSellerFilterInput {
  /** The cell's grouping keys. */
  entryId: string;
  currency: string;
  skip: number;
  take: number;
}

export interface BestSellerDrillResult {
  records: BestSellerOrderRow[];
  /** Distinct orders behind the cell — counted in SQL, never materialised. */
  total: number;
  /** The same SUM the summary took, over the same population. */
  netMinor: number;
}

/**
 * The ORDERS behind one (product, currency) cell of the best-sellers report.
 *
 * ## Why this groups by order, and why that is the whole task
 *
 * The obvious query joins `order_lines` to `orders` and returns a row per LINE.
 * It reads correctly, it returns the right orders, and it is wrong: an order
 * carrying the same product on two lines appears twice, so a cell reading
 * "17 orders" opens onto 19 rows. That is the fan-out the report's own
 * `COUNT(DISTINCT ol.order_id)` avoids and a naive drill-through reintroduces —
 * and it inflates, which is the direction nobody reports.
 *
 * So the grain here is the ORDER, and the lines are summed into it. The two
 * figures the caller may open a cell on then reconcile exactly with the
 * summary's: `total` is the report's `COUNT(DISTINCT ol.order_id)` and
 * `netMinor` is its `COALESCE(SUM(ol.net_cents), 0)`, over a predicate that is
 * not merely equivalent to the report's but is literally the same function.
 *
 * The report's `ret` LEFT JOIN is deliberately absent: it is grouped by
 * `order_line_id`, so it contributes at most one row per line and changes
 * neither figure. It exists there for the returns-adjusted UNITS columns, which
 * are not drillable for exactly that reason — see the definition.
 *
 * `total` and `netMinor` come from an aggregate over the same derived table
 * rather than from the page, because AC 9 is that a cell backed by a million
 * records is bounded: the page is one `LIMIT`, and the total is one `COUNT`.
 */
export async function loadBestSellerOrders(
  query: BestSellerDrillQuery,
): Promise<BestSellerDrillResult> {
  const filters = bestSellerFilters(query);
  filters.push(Prisma.sql`ol.product_entry_id = ${query.entryId}`);
  filters.push(Prisma.sql`o.currency = ${query.currency}`);
  const where = Prisma.join(filters, " AND ");

  // The order grain, once. Both the page and the totals read it.
  const perOrder = Prisma.sql`
    SELECT o.id            AS order_id,
           o.order_number  AS order_number,
           o.email         AS email,
           o.phone         AS phone,
           o.paid_at       AS paid_at,
           o.currency      AS currency,
           SUM(ol.quantity)                    AS units,
           COALESCE(SUM(ol.net_cents), 0)      AS net_minor
      FROM order_lines ol
      JOIN orders o ON o.id = ol.order_id
     WHERE ${where}
     GROUP BY o.id, o.order_number, o.email, o.phone, o.paid_at, o.currency`;

  const [totals] = await prisma.$queryRaw<{ total: bigint | number; net: bigint | number }[]>(
    Prisma.sql`SELECT COUNT(*) AS "total", COALESCE(SUM(g.net_minor), 0) AS "net"
                 FROM (${perOrder}) g`,
  );

  const rows = await prisma.$queryRaw<
    {
      orderId: string;
      orderNumber: string;
      email: string | null;
      phone: string | null;
      paidAt: Date | null;
      currency: string;
      units: bigint | number;
      netMinor: bigint | number;
    }[]
  >(Prisma.sql`
    SELECT g.order_id     AS "orderId",
           g.order_number AS "orderNumber",
           g.email        AS "email",
           g.phone        AS "phone",
           g.paid_at      AS "paidAt",
           g.currency     AS "currency",
           g.units        AS "units",
           g.net_minor    AS "netMinor"
      FROM (${perOrder}) g
     -- The tiebreaker is not decoration (AC 2). Two orders paid in the same
     -- millisecond under a bare paid_at ordering can swap between pages, so a
     -- caller reading page 2 sees a row they already saw and misses another.
     ORDER BY g.paid_at DESC NULLS LAST, g.order_id ASC
     LIMIT ${query.take} OFFSET ${query.skip}
  `);

  return {
    records: rows.map((r) => ({
      orderId: r.orderId,
      orderNumber: r.orderNumber,
      email: r.email,
      phone: r.phone,
      paidAt: r.paidAt,
      currency: r.currency,
      units: toNumber(r.units),
      netMinor: toNumber(r.netMinor),
    })),
    total: toNumber(totals?.total),
    netMinor: toNumber(totals?.net),
  };
}
