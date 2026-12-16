import { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../database/prisma.js";
import { sqlForOrg, type OrgScope } from "../../services/authz/scope.js";

/**
 * The revenue half of margin (M67 T67.3, #400).
 *
 * ## Why this is its own query and not `loadBestSellers` with one grouping key
 *
 * It nearly is, and the difference is the whole of AC 4. Best sellers ranks
 * products and therefore subtracts a return **from the window the unit was
 * sold in** (D-8's cohort b) — a claim accepted today must not suppress a
 * product that sold well this month.
 *
 * A margin report answers a different question: *what did this period earn.*
 * A return accepted in March against a January sale reduces March's revenue and
 * returns March's stock, because the ledger records the `returned_in` movement
 * in March and the cost comes back with it. Cost and revenue must be cut the
 * same way or the two halves of the margin describe two different periods, and
 * the figure is a subtraction between them.
 *
 * So returns here are counted in the window they were **accepted** in, which is
 * where their movement lands. Sharing best sellers' predicate would have made
 * the two halves disagree silently — the version of this mistake that survives
 * review, because every individual query is right.
 */

export interface MarginRevenueQuery {
  from: Date;
  to: Date;
  scope: { orgScope: OrgScope; organizationId: string };
  productUnitId?: string;
}

/** Net revenue in one transaction currency. Never added to another one. */
export interface MarginRevenueRow {
  currency: string;
  /** Gross, in the transaction currency's minor units. */
  grossMinor: number;
  /** Refunded back out of it, from claims accepted inside the window. */
  returnedMinor: number;
  netMinor: number;
  orders: number;
}

const toNumber = (value: bigint | number | null): number =>
  typeof value === "bigint" ? Number(value) : (value ?? 0);

export async function loadMarginRevenue(query: MarginRevenueQuery): Promise<MarginRevenueRow[]> {
  const scope = sqlForOrg(
    query.scope.orgScope,
    query.scope.organizationId,
    Prisma.raw('o."organization_id"'),
  );

  const rows = await prisma.$queryRaw<
    {
      currency: string;
      grossMinor: bigint | number;
      orders: bigint | number;
    }[]
  >(Prisma.sql`
    SELECT o.currency AS "currency",
           COALESCE(SUM(ol.net_cents), 0) AS "grossMinor",
           COUNT(DISTINCT ol.order_id) AS "orders"
      FROM order_lines ol
      JOIN orders o ON o.id = ol.order_id
     WHERE o.paid_at >= ${query.from}
       AND o.paid_at < ${query.to}
       AND o.cancelled_at IS NULL
       AND ${scope}
     GROUP BY o.currency
  `);

  /**
   * What came back, in the window it was ACCEPTED in.
   *
   * `outcome = 'ACCEPTED'` is the same filter `returns_by_product` and best
   * sellers both use, deliberately: a claim raised and refused is not a return,
   * and two reports disagreeing about what "returned" means is how an operator
   * ends up with two right answers.
   *
   * Dated on `resolved_at`, not on when the item was inspected: the restocking
   * movement is written at FINALISATION (M40 T40.1e), so this is the instant the
   * cost came back. An accepted item on a claim nobody has resolved has not
   * returned any stock either, and counting its revenue reduction now would put
   * the two halves of the margin in different periods — which is the one thing
   * this whole query exists to avoid.
   */
  const returns = await prisma.$queryRaw<
    { currency: string; returnedMinor: bigint | number }[]
  >(Prisma.sql`
    SELECT o.currency AS "currency",
           COALESCE(SUM(ci.accepted_qty * COALESCE(ol.unit_price_cents, 0)), 0) AS "returnedMinor"
      FROM claim_items ci
      JOIN order_lines ol ON ol.id = ci.order_line_id
      JOIN orders o ON o.id = ol.order_id
      JOIN claims c ON c.id = ci.claim_id
     WHERE ci.outcome = 'ACCEPTED'
       AND c.resolved_at >= ${query.from}
       AND c.resolved_at < ${query.to}
       AND ${scope}
     GROUP BY o.currency
  `);

  const returnedBy = new Map(returns.map((r) => [r.currency, toNumber(r.returnedMinor)]));
  const currencies = new Set([...rows.map((r) => r.currency), ...returnedBy.keys()]);

  return [...currencies].map((currency) => {
    const sale = rows.find((r) => r.currency === currency);
    const grossMinor = toNumber(sale?.grossMinor ?? 0);
    const returnedMinor = returnedBy.get(currency) ?? 0;
    return {
      currency,
      grossMinor,
      returnedMinor,
      // Not floored at zero. A window whose returns exceed its sales earned
      // NEGATIVE revenue, and that is a true and important thing to be able to
      // see — flooring it would report a bad month as a flat one.
      netMinor: grossMinor - returnedMinor,
      orders: toNumber(sale?.orders ?? 0),
    };
  });
}
