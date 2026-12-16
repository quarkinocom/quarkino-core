import { prisma } from "../../database/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";
import { sqlForOrg } from "../../services/authz/scope.js";
import type { ReportScopeInput } from "../../services/reports/types.js";

/**
 * The read side of the returns reports (M43 T43.2e).
 *
 * ## Two queries because there are two honest grains, and one that is missing
 *
 * A claim has exactly ONE reason, so credited value attributes to a reason
 * cleanly: the credit note a finalising claim issues carries
 * `payment_reference = 'claim:<id>'`, which is the join.
 *
 * It does NOT attribute to a PRODUCT, and that is the deliberate gap this file
 * exists to explain rather than paper over. Until #1325 every claim's note was
 * issued with `selection: { by: "amount" }`, and `allocateCreditByAmount`
 * spreads that amount pro-rata across EVERY line of the invoice. Those per-line
 * figures are a correct fiscal allocation and a wrong answer to "what did
 * returns of this product cost us" — they credit products nobody sent back.
 * Since #1325 a claim's note reverses the lines the claim names, but only
 * where each can be placed on the invoice, and falls back to the amount where
 * one cannot; every note issued before it is by amount. `ClaimItem.
 * line_gross_minor` is the claim's REQUEST value, which T43.2e AC2 rules out by
 * name. So the per-product report carries UNITS and no money, and says so in
 * its `meta`.
 *
 * ## Two dates, because a claim raised in one period is credited in another
 *
 * Volume buckets on `claims.raised_at` — when the customer asked. Credited
 * value buckets on the credit note's own `effective_at` — when the money went
 * back — which is the same treatment `document-report.service.ts` already
 * applies, and the correct fiscal one: a note issued in a later period than its
 * invoice belongs to the LATER period. The two columns therefore answer
 * slightly different questions about the same window, and the report's column
 * labels say which.
 *
 * ## Scoped through the shared helper, against the ORDER
 *
 * `Claim` is `scoped("Order")` in `scoped-tables.ts` — it has no organisation
 * column of its own — so every predicate below narrows on `o."organization_id"`
 * through `sqlForOrg`, qualified against the alias because a report that joins
 * several tables has more than one such column.
 */

/** A `text` column, narrowed rather than stringified — a raw row is `unknown`. */
function toText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** `bigint` from Postgres arrives as a JS BigInt through the pg adapter. */
function toNumber(value: unknown): number {
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "number") return value;
  return Number(value ?? 0);
}

export interface ReturnsQuery {
  from: Date;
  to: Date;
  /** The caller's reach; the predicate is built HERE, from the shared helper. */
  scope: ReportScopeInput;
  /** Narrow to one reason key. */
  reasonKey?: string;
  limit: number;
}

export interface ReturnsByReasonRow {
  reasonKey: string;
  reasonName: string;
  currency: string;
  claimsRaised: number;
  claimsResolved: number;
  claimsRejected: number;
  claimsOpen: number;
  itemsRequested: number;
  itemsAccepted: number;
  creditedMinor: number;
  creditNotes: number;
}

/**
 * Claims by reason and by currency, with what was actually credited.
 *
 * A FULL OUTER JOIN of two aggregates over the same window, because the two
 * halves do not cover the same rows: a claim raised in the window may not be
 * credited until the next one, and a note issued in the window may belong to a
 * claim raised in the last. Reporting only their intersection would understate
 * both, and reporting only the volume half would silently drop credited value
 * for a reason nobody claimed this month.
 *
 * The currency is the ORDER's, on the sales report's precedent: figures are
 * reported per transaction currency and never converted, so a reason claimed in
 * two currencies is two rows rather than one number that is the sum of two
 * different things.
 */
export async function loadReturnsByReason(query: ReturnsQuery): Promise<ReturnsByReasonRow[]> {
  const org = sqlForOrg(
    query.scope.orgScope,
    query.scope.organizationId,
    Prisma.raw('o."organization_id"'),
  );
  const reasonFilter = query.reasonKey
    ? Prisma.sql`AND c.reason_key = ${query.reasonKey}`
    : Prisma.empty;

  const rows = await prisma.$queryRaw<Record<string, unknown>[]>`
    WITH volume AS (
      SELECT
        c.reason_key                                             AS reason_key,
        o.currency                                               AS currency,
        COUNT(DISTINCT c.id)                                     AS claims_raised,
        COUNT(DISTINCT c.id) FILTER (WHERE s.category = 'RESOLVED')  AS claims_resolved,
        COUNT(DISTINCT c.id) FILTER (WHERE s.category = 'REJECTED')  AS claims_rejected,
        COUNT(DISTINCT c.id) FILTER (WHERE s.category IN ('RAISED', 'PROCESSING')) AS claims_open,
        COALESCE(SUM(ci.requested_qty), 0)                       AS items_requested,
        COALESCE(SUM(ci.accepted_qty) FILTER (WHERE ci.outcome = 'ACCEPTED'), 0) AS items_accepted
      FROM claims c
      JOIN orders o ON o.id = c.order_id
      JOIN claim_states s ON s.key = c.state_key
      LEFT JOIN claim_items ci ON ci.claim_id = c.id
      WHERE c.raised_at BETWEEN ${query.from} AND ${query.to}
        AND ${org}
        ${reasonFilter}
      GROUP BY c.reason_key, o.currency
    ),
    credited AS (
      SELECT
        c.reason_key            AS reason_key,
        d.currency              AS currency,
        SUM(d.gross_minor)      AS credited_minor,
        COUNT(*)                AS credit_notes
      FROM legal_documents d
      -- The join that makes per-REASON credited value honest: a claim's credit
      -- note records the refund it accompanies as claim:<id>, and a claim has
      -- exactly one reason.
      JOIN claims c ON c.id = SUBSTRING(d.payment_reference FROM 7)
      JOIN orders o ON o.id = c.order_id
      WHERE d.kind = 'CREDIT_NOTE'
        AND d.payment_reference LIKE 'claim:%'
        AND d.effective_at BETWEEN ${query.from} AND ${query.to}
        AND ${org}
        ${reasonFilter}
      GROUP BY c.reason_key, d.currency
    )
    SELECT
      COALESCE(v.reason_key, k.reason_key)        AS reason_key,
      COALESCE(r.name, COALESCE(v.reason_key, k.reason_key)) AS reason_name,
      COALESCE(v.currency, k.currency)            AS currency,
      COALESCE(v.claims_raised, 0)                AS claims_raised,
      COALESCE(v.claims_resolved, 0)              AS claims_resolved,
      COALESCE(v.claims_rejected, 0)              AS claims_rejected,
      COALESCE(v.claims_open, 0)                  AS claims_open,
      COALESCE(v.items_requested, 0)              AS items_requested,
      COALESCE(v.items_accepted, 0)               AS items_accepted,
      COALESCE(k.credited_minor, 0)               AS credited_minor,
      COALESCE(k.credit_notes, 0)                 AS credit_notes
    FROM volume v
    FULL OUTER JOIN credited k
      ON k.reason_key = v.reason_key AND k.currency = v.currency
    LEFT JOIN claim_reasons r ON r.key = COALESCE(v.reason_key, k.reason_key)
    ORDER BY COALESCE(v.claims_raised, 0) DESC, COALESCE(k.credited_minor, 0) DESC
    LIMIT ${query.limit}
  `;

  return rows.map((row) => ({
    reasonKey: toText(row.reason_key),
    reasonName: toText(row.reason_name),
    currency: toText(row.currency),
    claimsRaised: toNumber(row.claims_raised),
    claimsResolved: toNumber(row.claims_resolved),
    claimsRejected: toNumber(row.claims_rejected),
    claimsOpen: toNumber(row.claims_open),
    itemsRequested: toNumber(row.items_requested),
    itemsAccepted: toNumber(row.items_accepted),
    creditedMinor: toNumber(row.credited_minor),
    creditNotes: toNumber(row.credit_notes),
  }));
}

export interface ReturnsByProductRow {
  entryId: string;
  title: string;
  claims: number;
  unitsClaimed: number;
  unitsAccepted: number;
  unitsRejected: number;
  unitsSold: number;
}

/**
 * Returned units per product, against units sold in the SAME window.
 *
 * The rate is computed in the definition rather than here, because a product
 * with no sales must report NO RATE rather than a division by zero (AC3) — and
 * `NULL` out of SQL and `null` in a report row are two things to keep in step
 * when one place can decide it.
 *
 * `units_sold` counts settled, uncancelled orders exactly as the best-sellers
 * report does, so the denominator here and the numerator there are the same
 * population. Two different definitions of "sold" is how a return rate comes
 * out above 100% and nobody can say why.
 */
export async function loadReturnsByProduct(query: ReturnsQuery): Promise<ReturnsByProductRow[]> {
  const org = sqlForOrg(
    query.scope.orgScope,
    query.scope.organizationId,
    Prisma.raw('o."organization_id"'),
  );
  const reasonFilter = query.reasonKey
    ? Prisma.sql`AND c.reason_key = ${query.reasonKey}`
    : Prisma.empty;

  const rows = await prisma.$queryRaw<Record<string, unknown>[]>`
    WITH returned AS (
      SELECT
        ol.product_entry_id                     AS entry_id,
        COUNT(DISTINCT c.id)                    AS claims,
        COALESCE(SUM(ci.requested_qty), 0)      AS units_claimed,
        COALESCE(SUM(ci.accepted_qty) FILTER (WHERE ci.outcome = 'ACCEPTED'), 0) AS units_accepted,
        COALESCE(SUM(ci.requested_qty) FILTER (WHERE ci.outcome = 'REJECTED'), 0) AS units_rejected
      FROM claim_items ci
      JOIN claims c ON c.id = ci.claim_id
      JOIN order_lines ol ON ol.id = ci.order_line_id
      JOIN orders o ON o.id = c.order_id
      WHERE c.raised_at BETWEEN ${query.from} AND ${query.to}
        AND ol.product_entry_id IS NOT NULL
        AND ${org}
        ${reasonFilter}
      GROUP BY ol.product_entry_id
    ),
    sold AS (
      SELECT
        ol.product_entry_id        AS entry_id,
        COALESCE(SUM(ol.quantity), 0) AS units_sold,
        (ARRAY_AGG(ol.title ORDER BY o.paid_at DESC))[1] AS title
      FROM order_lines ol
      JOIN orders o ON o.id = ol.order_id
      WHERE o.paid_at BETWEEN ${query.from} AND ${query.to}
        AND o.cancelled_at IS NULL
        AND ol.product_entry_id IS NOT NULL
        AND ${org}
      GROUP BY ol.product_entry_id
    )
    SELECT
      r.entry_id                        AS entry_id,
      COALESCE(s.title, e.title, '')    AS title,
      r.claims                          AS claims,
      r.units_claimed                   AS units_claimed,
      r.units_accepted                  AS units_accepted,
      r.units_rejected                  AS units_rejected,
      COALESCE(s.units_sold, 0)         AS units_sold
    FROM returned r
    LEFT JOIN sold s ON s.entry_id = r.entry_id
    LEFT JOIN entries e ON e.id = r.entry_id
    ORDER BY r.units_claimed DESC, r.claims DESC
    LIMIT ${query.limit}
  `;

  return rows.map((row) => ({
    entryId: toText(row.entry_id),
    title: toText(row.title),
    claims: toNumber(row.claims),
    unitsClaimed: toNumber(row.units_claimed),
    unitsAccepted: toNumber(row.units_accepted),
    unitsRejected: toNumber(row.units_rejected),
    unitsSold: toNumber(row.units_sold),
  }));
}

/** One claim behind a returns-by-reason cell (M59 T59.2). */
export interface ReturnsClaimRow {
  claimId: string;
  orderId: string;
  orderNumber: string;
  raisedAt: Date;
  stateKey: string;
  outcome: string;
  currency: string;
}

export interface ReturnsByReasonDrillQuery {
  from: Date;
  to: Date;
  scope: ReportScopeInput;
  /** The report's own `reasonKey` filter, applied identically. */
  reasonKey?: string;
  /** The cell's grouping keys. */
  cellReasonKey: string;
  currency: string;
  skip: number;
  take: number;
}

export interface ReturnsByReasonDrillResult {
  records: ReturnsClaimRow[];
  /** Distinct claims raised in the window under that reason and currency. */
  total: number;
}

/**
 * The CLAIMS behind one (reason, currency) cell of the returns-by-reason report.
 *
 * ## The join that is deliberately not here
 *
 * The summary's volume aggregate joins `claim_items` so it can sum requested
 * and accepted units on the same pass, and it survives that join only because
 * every count in it is a `COUNT(DISTINCT c.id)`. A drill-through written from
 * the same FROM clause without the DISTINCT returns one row per claim ITEM: a
 * cell reading "9 claims" opens onto fourteen rows, nine claims appearing
 * between one and three times each.
 *
 * That is the classic shape of this bug and it inflates, which is why it is
 * rarely reported. So the record grain here is the CLAIM, `claim_items` is not
 * joined at all, and the count is a plain `COUNT(*)` over rows that are already
 * distinct — a stronger guarantee than a `DISTINCT` that has to be remembered.
 *
 * The window predicate is `raised_at`, matching the volume half of the summary
 * rather than the credited half. The two halves bucket on different dates on
 * purpose (a claim raised in one period is credited in the next), so a
 * drill-through can only be bound to one of them, and `claimsRaised` is the
 * measure the definition declares drillable for exactly that reason.
 */
export async function loadClaimsForReason(
  query: ReturnsByReasonDrillQuery,
): Promise<ReturnsByReasonDrillResult> {
  const org = sqlForOrg(
    query.scope.orgScope,
    query.scope.organizationId,
    Prisma.raw('o."organization_id"'),
  );
  const filters: Prisma.Sql[] = [
    Prisma.sql`c.raised_at BETWEEN ${query.from} AND ${query.to}`,
    org,
    Prisma.sql`c.reason_key = ${query.cellReasonKey}`,
    Prisma.sql`o.currency = ${query.currency}`,
  ];
  // The report's own declared filter, applied identically. A cell can only have
  // been produced under it, so omitting it would widen the records past the
  // number they are being compared with.
  if (query.reasonKey !== undefined) {
    filters.push(Prisma.sql`c.reason_key = ${query.reasonKey}`);
  }
  const where = Prisma.join(filters, " AND ");
  const from = Prisma.sql`FROM claims c
      JOIN orders o ON o.id = c.order_id
      JOIN claim_states s ON s.key = c.state_key
     WHERE ${where}`;

  const [totals] = await prisma.$queryRaw<{ total: bigint | number }[]>(
    Prisma.sql`SELECT COUNT(*) AS "total" ${from}`,
  );

  const rows = await prisma.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
    SELECT c.id           AS "claimId",
           c.order_id     AS "orderId",
           o.order_number AS "orderNumber",
           c.raised_at    AS "raisedAt",
           c.state_key    AS "stateKey",
           s.category     AS "outcome",
           o.currency     AS "currency"
    ${from}
     -- The id is the tiebreaker (AC 2): two claims raised in the same
     -- millisecond would otherwise be free to swap between pages.
     ORDER BY c.raised_at DESC, c.id ASC
     LIMIT ${query.take} OFFSET ${query.skip}
  `);

  return {
    records: rows.map((row) => ({
      claimId: toText(row.claimId),
      orderId: toText(row.orderId),
      orderNumber: toText(row.orderNumber),
      raisedAt: row.raisedAt as Date,
      stateKey: toText(row.stateKey),
      outcome: toText(row.outcome),
      currency: toText(row.currency),
    })),
    total: toNumber(totals?.total),
  };
}
