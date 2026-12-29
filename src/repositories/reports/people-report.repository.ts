import { prisma } from "../../database/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";
import { sqlForOrg } from "../../services/authz/scope.js";
import type { ReportScopeInput } from "../../services/reports/types.js";

/**
 * The read side of the customer-value report (M43 T43.2c).
 *
 * ## One query, not one per customer
 *
 * The whole report is a single grouped scan. That is not an optimisation
 * detail — it is the AC (T43.2c AC4, asserted by query count), and the shape
 * it is guarding against is the obvious one: list the customers, then ask the
 * orders table about each. On a shop with ten thousand customers that is ten
 * thousand round trips behind a screen an operator opens once a week.
 *
 * ## Guest attribution
 *
 * An order carries `user_id` when the buyer had an account and always carries
 * `email`. Aggregating by EMAIL therefore counts a person who ordered twice as
 * a guest and once signed-in as one customer, which is almost always what a
 * merchandiser means — and is a privacy decision, not only a numeric one,
 * because it links three orders to one identity. It is documented in the
 * report's own payload rather than only here.
 */

function toNumber(value: unknown): number {
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "number") return value;
  return Number(value ?? 0);
}

export interface CustomerValueQuery {
  from: Date;
  to: Date;
  /** The caller's reach; the predicate is built HERE, from the shared helper. */
  scope: ReportScopeInput;
  customerGroupKey?: string;
  minTotalMinor?: number;
  maxTotalMinor?: number;
  limit: number;
}

export interface CustomerValueRow {
  email: string | null;
  /** The customer of orders with no email (#68); null where there is one. */
  phone: string | null;
  /** The account behind the email, when any of the orders had one. */
  userId: string | null;
  currency: string;
  orders: number;
  totalMinor: number;
  averageMinor: number;
  refundedMinor: number;
  firstOrderAt: Date;
  lastOrderAt: Date;
  customerGroup: string | null;
}

/**
 * Per-customer aggregates over the window, in one grouped scan.
 *
 * Grouped by currency as well as email, on the sales report's precedent: a
 * lifetime value that adds euros to pounds is not a figure anybody can act on.
 * The order is a place within a currency for the same reason: the best customer
 * of each, then the second of each.
 */
export async function loadCustomerValue(query: CustomerValueQuery): Promise<CustomerValueRow[]> {
  const filters: Prisma.Sql[] = [
    Prisma.sql`o.paid_at BETWEEN ${query.from} AND ${query.to}`,
    Prisma.sql`o.cancelled_at IS NULL`,
    sqlForOrg(query.scope.orgScope, query.scope.organizationId, Prisma.raw('o."organization_id"')),
  ];
  if (query.customerGroupKey !== undefined) {
    filters.push(
      Prisma.sql`o.rules_snapshot -> 'pricing' ->> 'customerGroupKey' = ${query.customerGroupKey}`,
    );
  }
  const having: Prisma.Sql[] = [];
  if (query.minTotalMinor !== undefined) {
    having.push(Prisma.sql`SUM(o.total_cents) >= ${query.minTotalMinor}`);
  }
  if (query.maxTotalMinor !== undefined) {
    having.push(Prisma.sql`SUM(o.total_cents) <= ${query.maxTotalMinor}`);
  }
  const havingClause = having.length
    ? Prisma.sql`HAVING ${Prisma.join(having, " AND ")}`
    : Prisma.empty;

  const rows = await prisma.$queryRaw<
    {
      email: string | null;
      phone: string | null;
      userId: string | null;
      currency: string;
      orders: bigint | number;
      totalMinor: bigint | number;
      refundedMinor: bigint | number;
      firstOrderAt: Date;
      lastOrderAt: Date;
      customerGroup: string | null;
    }[]
  >(Prisma.sql`
    SELECT o.email AS "email",
           CASE WHEN o.email IS NULL THEN o.phone END AS "phone",
           MAX(o.user_id) AS "userId",
           o.currency AS "currency",
           COUNT(*) AS "orders",
           SUM(o.total_cents) AS "totalMinor",
           SUM(o.refunded_cents - COALESCE((
             SELECT SUM(a.past_total_minor) FROM order_refund_attempts a
              WHERE a.order_id = o.id AND a.outcome <> 'FAILED' AND o.refunded_cents > 0
           ), 0)) AS "refundedMinor",
           MIN(o.paid_at) AS "firstOrderAt",
           MAX(o.paid_at) AS "lastOrderAt",
           (array_agg(o.rules_snapshot -> 'pricing' ->> 'customerGroupKey'
                      ORDER BY o.paid_at DESC))[1] AS "customerGroup"
      FROM orders o
     WHERE ${Prisma.join(filters, " AND ")}
     GROUP BY o.email, CASE WHEN o.email IS NULL THEN o.phone END, o.currency
     ${havingClause}
     ORDER BY ROW_NUMBER() OVER (
                PARTITION BY o.currency ORDER BY SUM(o.total_cents) DESC,
                         COALESCE(o.email, MAX(o.phone)) ASC),
              o.currency
     LIMIT ${query.limit}
  `);

  return rows.map((r) => {
    const orders = toNumber(r.orders);
    const totalMinor = toNumber(r.totalMinor);
    return {
      email: r.email,
      phone: r.phone,
      userId: r.userId,
      currency: r.currency,
      orders,
      totalMinor,
      // Integer minor units throughout — a rounded average, never a float that
      // a client might print with fifteen decimal places.
      averageMinor: orders === 0 ? 0 : Math.round(totalMinor / orders),
      refundedMinor: toNumber(r.refundedMinor),
      firstOrderAt: r.firstOrderAt,
      lastOrderAt: r.lastOrderAt,
      customerGroup: r.customerGroup,
    };
  });
}

/**
 * The read side of the cohort-retention report (M59 T59.5).
 *
 * ## Why this returns orders and not a triangle
 *
 * The bucketing is done in TypeScript, by `periodKey`, and not by
 * `date_trunc`. That is not a preference: the reports honour a calendar
 * (T62.2), and Farvardin is not a `date_trunc('month')`. A SQL-side triangle
 * would be correct in Gregorian and quietly wrong in Persian — the rows would
 * still add up, they would just be attributed to the wrong months, which is the
 * kind of wrong nobody finds by looking.
 *
 * So the database does what only it can do — find every customer whose FIRST
 * order ever falls in the window, and every order those customers have placed
 * since — and the assembly happens where the calendar lives.
 *
 * ## Why "first order EVER" rather than "first order in the window"
 *
 * A window-local first order invents cohorts. Ask for March to June and a
 * customer who has been buying since 2024 becomes a brand-new March cohort
 * member, and their next purchase becomes retention. The cohort is a fact about
 * the customer, not about the question, so the first order is found over all
 * time and the window then selects which cohorts are reported.
 */
export interface CohortRetentionQuery {
  from: Date;
  to: Date;
  /** Orders after this instant are not counted — the report's own `now`. */
  until: Date;
  scope: ReportScopeInput;
}

export interface CohortOrderRow {
  /**
   * Whose order: its email, or its phone where it has no email (#68), on the
   * customer-value report's precedent. Only counted, never shown.
   */
  email: string;
  /** The customer's first paid order, over all time. */
  firstAt: Date;
  /** One order of theirs, at or after that first one. */
  paidAt: Date;
}

/**
 * Every order placed by every customer whose first order falls in the window.
 *
 * One query. The alternative — the cohort list, then one query per cohort — is
 * a round trip per month of the window, and the useful windows here are years.
 */
export async function loadCohortOrders(query: CohortRetentionQuery): Promise<CohortOrderRow[]> {
  const base = (alias: string): Prisma.Sql =>
    Prisma.join(
      [
        Prisma.sql`${Prisma.raw(alias)}.paid_at IS NOT NULL`,
        Prisma.sql`${Prisma.raw(alias)}.cancelled_at IS NULL`,
        sqlForOrg(
          query.scope.orgScope,
          query.scope.organizationId,
          Prisma.raw(`${alias}."organization_id"`),
        ),
      ],
      " AND ",
    );

  return prisma.$queryRaw<CohortOrderRow[]>(Prisma.sql`
    WITH firsts AS (
      SELECT COALESCE(f.email, f.phone) AS email, MIN(f.paid_at) AS first_at
        FROM orders f
       WHERE ${base("f")}
       GROUP BY COALESCE(f.email, f.phone)
    )
    SELECT c.email AS "email",
           c.first_at AS "firstAt",
           o.paid_at AS "paidAt"
      FROM firsts c
      JOIN orders o
        ON COALESCE(o.email, o.phone) = c.email
       AND ${base("o")}
       AND o.paid_at >= c.first_at
       AND o.paid_at <= ${query.until}
     WHERE c.first_at BETWEEN ${query.from} AND ${query.to}
     ORDER BY c.email ASC, o.paid_at ASC
  `);
}
