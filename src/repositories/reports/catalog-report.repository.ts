import { prisma } from "../../database/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";
import { sqlForOrg, whereForOrg } from "../../services/authz/scope.js";
import type { ReportScopeInput } from "../../services/reports/types.js";

/**
 * The read side of the catalogue reports (M43 T43.2b, T43.2d).
 *
 * Both are answerable only because M38 landed: the stock LEDGER is what makes
 * "how long has this been sitting here" a measurement rather than a guess, and
 * the waitlist is what makes "somebody wanted this and could not have it" a
 * number. Before them the honest answer to either question was "we do not
 * record that", and the breakdown is explicit that an approximated report is
 * worse than a missing one.
 */

function toNumber(value: unknown): number {
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "number") return value;
  return Number(value ?? 0);
}

function toNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  return toNumber(value);
}

export interface UnsoldStockQuery {
  from: Date;
  to: Date;
  /** The caller's reach; the predicate is built HERE, from the shared helper. */
  scope: ReportScopeInput;
  categoryTermId?: string;
  minDaysInStock?: number;
  maxDaysInStock?: number;
  limit: number;
}

export interface UnsoldStockRow {
  productUnitId: string;
  code: string | null;
  translationGroupId: string;
  availability: string;
  quantity: number;
  /** Null when no stock-in movement exists — unknown, not zero (AC2). */
  daysInStock: number | null;
  /** When the current clock started; null for the same reason. */
  inStockSince: Date | null;
  /** Null when the movement recorded no cost — blank, not zero (AC4). */
  acquisitionValueMinor: number | null;
}

/**
 * Units with no sale inside the window, with days in stock from the ledger.
 *
 * ## The clock rule (AC3)
 *
 * The clock starts at the LATEST **stock-in-shaped** movement — `stock_in` or
 * `returned_in` — not the first one and not `created_at`. A piece that was
 * sold and came back is capital tied up again from the day it came back, and
 * dating it from its original arrival would report a three-day-old return as a
 * two-year-old dead stock line. A unit with neither movement reports `null`
 * rather than falling back to `created_at`: a row created before the ledger
 * existed has no measured answer, and inventing one from an unrelated
 * timestamp is exactly the dishonesty the breakdown names.
 *
 * ## The acquisition value
 *
 * Read from the SAME movement that started the clock, so the figure and the
 * age describe the same event. Null when that movement recorded no
 * `unit_cost_minor`, which is what "not recorded" must look like — a zero
 * would total as if the goods were free.
 */
export async function loadUnsoldStock(query: UnsoldStockQuery): Promise<UnsoldStockRow[]> {
  const filters: Prisma.Sql[] = [
    // Qualified against the `u` alias, for the reason the commerce repository
    // gives: the helper's default column is ambiguous across a join.
    sqlForOrg(query.scope.orgScope, query.scope.organizationId, Prisma.raw('u."organization_id"')),
    // No sale of this unit inside the window. The ledger is the source: a
    // `sold_out` movement is written in the same transaction as the sale.
    Prisma.sql`NOT EXISTS (
      SELECT 1 FROM stock_movements sm
       WHERE sm.product_unit_id = u.id
         AND sm.kind = 'sold_out'
         AND sm.occurred_at BETWEEN ${query.from} AND ${query.to})`,
  ];
  if (query.categoryTermId !== undefined) {
    filters.push(
      Prisma.sql`EXISTS (
        SELECT 1 FROM entries e
          JOIN entry_terms et ON et.entry_id = e.id
         WHERE e.translation_group_id = u.translation_group_id
           AND et.term_id = ${query.categoryTermId})`,
    );
  }

  const havingParts: Prisma.Sql[] = [];
  if (query.minDaysInStock !== undefined) {
    havingParts.push(
      Prisma.sql`clock.occurred_at IS NOT NULL
                 AND clock.occurred_at <= NOW() - (${query.minDaysInStock} * INTERVAL '1 day')`,
    );
  }
  if (query.maxDaysInStock !== undefined) {
    havingParts.push(
      Prisma.sql`clock.occurred_at IS NOT NULL
                 AND clock.occurred_at >= NOW() - (${query.maxDaysInStock} * INTERVAL '1 day')`,
    );
  }
  const bands = havingParts.length ? Prisma.join(havingParts, " AND ") : Prisma.sql`TRUE`;

  const rows = await prisma.$queryRaw<
    {
      productUnitId: string;
      code: string | null;
      translationGroupId: string;
      availability: string;
      quantity: number;
      inStockSince: Date | null;
      acquisitionValueMinor: bigint | number | null;
    }[]
  >(Prisma.sql`
    SELECT u.id AS "productUnitId",
           u.code AS "code",
           u.translation_group_id AS "translationGroupId",
           u.availability AS "availability",
           u.quantity AS "quantity",
           clock.occurred_at AS "inStockSince",
           CASE WHEN clock.unit_cost_minor IS NULL THEN NULL
                ELSE clock.unit_cost_minor * ABS(clock.quantity) END AS "acquisitionValueMinor"
      FROM product_units u
      LEFT JOIN LATERAL (
        SELECT sm.occurred_at, sm.unit_cost_minor, sm.quantity
          FROM stock_movements sm
         WHERE sm.product_unit_id = u.id
           AND sm.kind IN ('stock_in', 'returned_in')
         ORDER BY sm.occurred_at DESC
         LIMIT 1
      ) clock ON TRUE
     WHERE ${Prisma.join(filters, " AND ")}
       AND ${bands}
     ORDER BY clock.occurred_at ASC NULLS LAST, u.id ASC
     LIMIT ${query.limit}
  `);

  const now = Date.now();
  return rows.map((r) => ({
    productUnitId: r.productUnitId,
    code: r.code,
    translationGroupId: r.translationGroupId,
    availability: r.availability,
    quantity: toNumber(r.quantity),
    inStockSince: r.inStockSince,
    daysInStock: r.inStockSince
      ? Math.floor((now - new Date(r.inStockSince).getTime()) / 86_400_000)
      : null,
    acquisitionValueMinor: toNullableNumber(r.acquisitionValueMinor),
  }));
}

/** A hold that ended inside the window, with what ended it. */
export interface DemandHoldRow {
  productUnitId: string;
  expiresAt: Date;
  releasedAt: Date | null;
  status: string;
  quantity: number;
}

/**
 * Reservations that ENDED inside the window.
 *
 * Whether a hold expired or was released early is not a column — both are
 * `RELEASED` — but it is derivable, and derivable precisely: the sweep sets
 * `released_at` when `expires_at` has already passed, so `released_at >=
 * expires_at` is an expiry and anything earlier is a deliberate release. That
 * distinction is made in the report rather than here, beside the sentence
 * explaining it.
 */
export function loadDemandHolds(
  from: Date,
  to: Date,
  scope: ReportScopeInput,
): Promise<DemandHoldRow[]> {
  return prisma.reservation.findMany({
    where: {
      releasedAt: { gte: from, lte: to },
      status: { in: ["RELEASED", "CONSUMED"] },
      // A reservation has no organisation of its own — it belongs to the one
      // its unit does — so the helper's fragment is applied to the unit.
      productUnit: whereForOrg(scope.orgScope, scope.organizationId),
    },
    select: {
      productUnitId: true,
      expiresAt: true,
      releasedAt: true,
      status: true,
      quantity: true,
    },
  });
}

/** A waitlist join inside the window, with whether it was later served. */
export interface WaitlistRow {
  productUnitId: string;
  createdAt: Date;
  notifiedAt: Date | null;
  purchasedAt: Date | null;
}

export function loadWaitlistJoins(
  from: Date,
  to: Date,
  scope: ReportScopeInput,
): Promise<WaitlistRow[]> {
  return prisma.stockWaitlistEntry.findMany({
    where: {
      createdAt: { gte: from, lte: to },
      // As above: the entry belongs to its unit's organisation.
      productUnit: whereForOrg(scope.orgScope, scope.organizationId),
    },
    select: {
      productUnitId: true,
      createdAt: true,
      notifiedAt: true,
      purchasedAt: true,
    },
  });
}

/**
 * The display code for a set of units, so a report row names something.
 *
 * Narrowed even though the ids came from a narrowed read: a label lookup that
 * trusted its argument would disclose a unit's code to anybody who could get an
 * id into the list, and the id is the cheap half of that.
 */
export async function loadUnitLabels(
  ids: string[],
  scope: ReportScopeInput,
): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const units = await prisma.productUnit.findMany({
    where: { id: { in: ids }, ...whereForOrg(scope.orgScope, scope.organizationId) },
    select: { id: true, code: true, translationGroupId: true },
  });
  return new Map(units.map((u) => [u.id, u.code ?? u.translationGroupId]));
}

export interface PriceHistoryQuery {
  from: Date;
  to: Date;
  /** The caller's reach; the predicate is built HERE, from the shared helper. */
  scope: ReportScopeInput;
  /** Narrow to one entry. */
  entryId?: string;
  /** Narrow to one currency. Never a conversion — see the note on the loader. */
  currencyCode?: string;
  /** How many (entry, currency) series to report on. */
  limit: number;
}

/** One day's bar, as the report rolls it up. */
export interface PriceHistoryDayRow {
  entryId: string;
  title: string;
  currencyCode: string;
  day: Date;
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
 * Every daily bar in the window, for a BOUNDED set of series.
 *
 * ## Why two queries and not one
 *
 * A window of ninety days over a catalogue of ten thousand entries in two
 * currencies is nearly two million bars, and no report should be able to ask
 * for that by accident. So the first query picks the `(entry, currency)` series
 * the report will cover — ordered by how much was observed, so the busiest
 * prices are the ones a bounded report shows — and the second loads only their
 * bars. The bound is on SERIES rather than on rows, because half a series is a
 * chart with a cliff in it that nothing explains.
 *
 * ## Currencies are never converted
 *
 * Each series is reported in the currency it was recorded in. The sales report
 * already refuses to convert, for the reason that applies here twice over: a
 * price converted at today's rate is not what anything cost, and a series
 * converted at today's rate would move every historical figure whenever the
 * rate did.
 *
 * ## The narrowing is through the ENTRY
 *
 * `entry_price_history` carries no organisation column — it belongs to the
 * organisation its entry does, by construction (the same rule M38 applies to
 * stock movements). Both queries join `entries` and narrow on `e.organization_id`.
 */
export async function loadPriceHistory(query: PriceHistoryQuery): Promise<PriceHistoryDayRow[]> {
  const filters: Prisma.Sql[] = [
    sqlForOrg(query.scope.orgScope, query.scope.organizationId, Prisma.raw('e."organization_id"')),
    Prisma.sql`h.day >= ${query.from}::date AND h.day <= ${query.to}::date`,
    Prisma.sql`e.deleted_at IS NULL`,
  ];
  if (query.entryId !== undefined) filters.push(Prisma.sql`h.entry_id = ${query.entryId}`);
  if (query.currencyCode !== undefined) {
    filters.push(Prisma.sql`h.currency_code = ${query.currencyCode}`);
  }
  const where = Prisma.join(filters, " AND ");

  const series = await prisma.$queryRaw<{ entryId: string; currencyCode: string }[]>(Prisma.sql`
    SELECT h.entry_id AS "entryId", h.currency_code AS "currencyCode"
      FROM entry_price_history h
      JOIN entries e ON e.id = h.entry_id
     WHERE ${where}
     GROUP BY h.entry_id, h.currency_code
     ORDER BY SUM(h.samples) DESC, h.entry_id ASC, h.currency_code ASC
     LIMIT ${query.limit}
  `);
  if (series.length === 0) return [];

  const pairs = Prisma.join(
    series.map((s) => Prisma.sql`(${s.entryId}, ${s.currencyCode})`),
    ", ",
  );
  const rows = await prisma.$queryRaw<PriceHistoryDayRow[]>(Prisma.sql`
    SELECT h.entry_id AS "entryId",
           e.title AS "title",
           h.currency_code AS "currencyCode",
           h.day AS "day",
           h.list_open_minor AS "listOpenMinor",
           h.list_high_minor AS "listHighMinor",
           h.list_low_minor AS "listLowMinor",
           h.list_close_minor AS "listCloseMinor",
           h.effective_open_minor AS "effectiveOpenMinor",
           h.effective_high_minor AS "effectiveHighMinor",
           h.effective_low_minor AS "effectiveLowMinor",
           h.effective_close_minor AS "effectiveCloseMinor",
           h.samples AS "samples"
      FROM entry_price_history h
      JOIN entries e ON e.id = h.entry_id
     WHERE ${where}
       AND (h.entry_id, h.currency_code) IN (${pairs})
     ORDER BY h.entry_id ASC, h.currency_code ASC, h.day ASC
  `);
  return rows.map((r) => ({ ...r, samples: toNumber(r.samples) }));
}

/**
 * The first day this instance has any bar for, or null when it has none.
 *
 * The report says this out loud because the absence before it is PERMANENT: a
 * price series cannot be backfilled, and an operator looking at an empty chart
 * for last year needs to know they are looking at a limit of the data rather
 * than at a shop that sold nothing.
 */
export async function firstCapturedPriceDay(scope: ReportScopeInput): Promise<Date | null> {
  const rows = await prisma.$queryRaw<{ day: Date }[]>(Prisma.sql`
    SELECT MIN(h.day) AS "day"
      FROM entry_price_history h
      JOIN entries e ON e.id = h.entry_id
     WHERE ${sqlForOrg(scope.orgScope, scope.organizationId, Prisma.raw('e."organization_id"'))}
  `);
  return rows[0]?.day ?? null;
}
