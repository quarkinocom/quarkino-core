import { prisma } from "../../database/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";

/**
 * The write side of the price series (M55 T55.1b, #556).
 *
 * ## The fold IS the SQL, and there is deliberately no second copy of it
 *
 * An OHLC bar merges by taking the greater high, the lesser low, the earliest
 * open and the latest close. That could be written twice — once as a pure
 * TypeScript function over the existing row and once as the statement that
 * stores it — and the two would disagree the first time either was changed.
 * So it is written once, as one `INSERT … ON CONFLICT DO UPDATE`, and the pure
 * half of this feature is the OBSERVATION (what the price was), not the merge.
 *
 * Writing it as one statement is not tidiness. It is what makes the fold safe
 * under two price writes landing on the same day at the same moment: Postgres
 * takes the row lock for the conflicting insert itself, so the second writer's
 * `GREATEST` sees the first writer's committed value. A read-then-write would
 * compute both new bars from the same stale row and the higher of the two highs
 * would simply vanish — with no error, no failing test, and no way to notice
 * afterwards, because the observation it came from was never stored anywhere
 * else. That is the property `T55.1b AC13` stages a real race for.
 *
 * Postgres evaluates every `SET` expression against the OLD row, which is what
 * lets `list_open_minor` decide by comparing against the row's existing
 * `first_observed_at` in the same statement that moves it.
 *
 * ## The id is derived, on `entry_visit_daily`'s precedent
 *
 * A raw insert gets no `@default(cuid())`, and a random id would make the
 * statement non-idempotent in the only way that matters — a retry that lost its
 * conflict target. `md5(entry:currency:day)` is the same answer the daily visit
 * fold already gives, and it is stable across retries by construction.
 */

/** One observation of what a thing cost, at an instant. */
export interface PriceObservation {
  entryId: string;
  currencyCode: string;
  /** The civil day in the report time zone, `YYYY-MM-DD` — never a UTC day. */
  day: string;
  /** The authored price, in integer minor units. */
  listMinor: number;
  /** The price after campaigns; equal to `listMinor` when none is in force. */
  effectiveMinor: number;
  /** When it was observed. Decides which end of the bar this value lands on. */
  at: Date;
}

/**
 * A Prisma client or an open transaction — the transaction client's type, which
 * the full client also satisfies, so the sampler can pass `prisma` directly.
 *
 * Taken as a parameter rather than reached for, because the fold's whole
 * correctness claim is that it commits with the price write it describes
 * (T55.1b AC12): a history row that can be committed without its source is the
 * defect M50's effect ledger established the rule against (#285).
 */
export type PriceHistoryClient = Prisma.TransactionClient;

/**
 * The bar a row belongs to, and the row that opens it.
 *
 * Both writers below need the same two things: WHICH bar an observation lands
 * on, and what a brand-new bar looks like. They differ only in what happens on
 * a conflict. Written twice they would be two answers to one question — the id
 * expression in particular, which nothing would catch if they drifted, because
 * the unique index would still keep the table correct while the two statements
 * disagreed about what a bar is called.
 *
 * So it is one fragment, used by both.
 */
function newBarRow(observation: PriceObservation) {
  const { entryId, currencyCode, day, listMinor, effectiveMinor, at } = observation;
  return Prisma.sql`
    INSERT INTO entry_price_history (
      id, entry_id, currency_code, day,
      list_open_minor, list_high_minor, list_low_minor, list_close_minor,
      effective_open_minor, effective_high_minor, effective_low_minor, effective_close_minor,
      samples, first_observed_at, last_observed_at, created_at, updated_at
    ) VALUES (
      md5(${entryId} || ':' || ${currencyCode} || ':' || ${day}),
      ${entryId}, ${currencyCode}, ${day}::date,
      ${listMinor}, ${listMinor}, ${listMinor}, ${listMinor},
      ${effectiveMinor}, ${effectiveMinor}, ${effectiveMinor}, ${effectiveMinor},
      1, ${at}, ${at}, NOW(), NOW()
    )
  `;
}

/** The unique key a bar conflicts on. Named once, so both writers target it. */
const BAR_CONFLICT_TARGET = Prisma.sql`ON CONFLICT (entry_id, currency_code, day)`;

/**
 * Fold one observation into its day's bar, creating the bar if it is the first.
 *
 * Returns the number of rows the statement touched — 1 always, in practice, and
 * asserted by the caller's tests rather than trusted.
 */
export function foldPriceObservation(
  client: PriceHistoryClient,
  observation: PriceObservation,
): Promise<number> {
  return client.$executeRaw(Prisma.sql`
    ${newBarRow(observation)}
    ${BAR_CONFLICT_TARGET} DO UPDATE SET
      list_high_minor = GREATEST(entry_price_history.list_high_minor, EXCLUDED.list_high_minor),
      list_low_minor  = LEAST(entry_price_history.list_low_minor, EXCLUDED.list_low_minor),
      effective_high_minor =
        GREATEST(entry_price_history.effective_high_minor, EXCLUDED.effective_high_minor),
      effective_low_minor =
        LEAST(entry_price_history.effective_low_minor, EXCLUDED.effective_low_minor),
      -- The OPEN moves only for an observation earlier than everything seen so
      -- far, which is what makes a late-arriving backfill land correctly rather
      -- than overwrite the morning's price with the afternoon's.
      list_open_minor = CASE
        WHEN EXCLUDED.first_observed_at < entry_price_history.first_observed_at
          THEN EXCLUDED.list_open_minor ELSE entry_price_history.list_open_minor END,
      effective_open_minor = CASE
        WHEN EXCLUDED.first_observed_at < entry_price_history.first_observed_at
          THEN EXCLUDED.effective_open_minor ELSE entry_price_history.effective_open_minor END,
      -- The CLOSE takes the latest, and ties go to the newcomer so that
      -- observing the same instant twice is idempotent in the figures.
      list_close_minor = CASE
        WHEN EXCLUDED.last_observed_at >= entry_price_history.last_observed_at
          THEN EXCLUDED.list_close_minor ELSE entry_price_history.list_close_minor END,
      effective_close_minor = CASE
        WHEN EXCLUDED.last_observed_at >= entry_price_history.last_observed_at
          THEN EXCLUDED.effective_close_minor ELSE entry_price_history.effective_close_minor END,
      samples = entry_price_history.samples + 1,
      first_observed_at =
        LEAST(entry_price_history.first_observed_at, EXCLUDED.first_observed_at),
      last_observed_at =
        GREATEST(entry_price_history.last_observed_at, EXCLUDED.last_observed_at),
      updated_at = NOW()
  `);
}

/**
 * Write the OPENING bar for a day, and leave an existing one alone (T55.1c AC4).
 *
 * The same row as {@link foldPriceObservation}, with the opposite conflict
 * behaviour, and that is the whole of the difference: a bar that already exists
 * rests on something that was actually observed, and a derived figure must not
 * bump its `samples`, move its close, or widen its range. **A real observation
 * outranks a derived one**, so the conflict does nothing at all rather than
 * merging.
 *
 * Returns 1 when the bar was created and 0 when one was already there, which is
 * what makes the backfill's own idempotency countable rather than assumed.
 */
export function seedOpeningBar(observation: PriceObservation): Promise<number> {
  return prisma.$executeRaw(Prisma.sql`
    ${newBarRow(observation)}
    ${BAR_CONFLICT_TARGET} DO NOTHING
  `);
}

/** One entry's authored public price, as the sampler consumes it. */
export interface PricedEntryRow {
  /** The `entry_prices` row's own id — the cursor a paged pass walks by. */
  priceId: string;
  entryId: string;
  currencyCode: string;
  amountMinor: number;
  typeKey: string;
  termIds: string[];
}

/** Where a paged pass over the priced catalogue has got to. */
export interface PricePage {
  /** Rows per query. */
  take: number;
  /** Resume after this `entry_prices` id; omit for the first page. */
  after?: string;
}

/**
 * Every PUBLIC authored price, with what a campaign needs to match against.
 *
 * Public means the price list is null and the product unit is null — the row
 * that prices the product itself rather than one list's or one unit's version
 * of it. That is D-1's dimensionality expressed as a `WHERE`, and it is here
 * rather than in the service so the exclusion is one query to read rather than
 * a filter somebody can forget downstream.
 *
 * `valid_from` / `valid_to` are honoured, because a staged price that has not
 * started is not what the shop is charging.
 *
 * **Paged, by the price row's own id.** Both callers walk the whole priced
 * catalogue, and a shop with a hundred thousand prices would otherwise hold all
 * of them — plus every term edge — in memory at once (T55.1c AC5). The cursor is
 * `entry_prices.id` rather than an offset, so a row written mid-pass cannot make
 * the pass skip or repeat one.
 */
export async function loadPublicAuthoredPrices(
  at: Date,
  page: PricePage,
): Promise<PricedEntryRow[]> {
  const rows = await prisma.$queryRaw<
    {
      priceId: string;
      entryId: string;
      currencyCode: string;
      amountMinor: number;
      typeKey: string;
    }[]
  >(Prisma.sql`
    SELECT p.id AS "priceId",
           p.entry_id AS "entryId",
           p.currency_code AS "currencyCode",
           p.amount_minor AS "amountMinor",
           ct.key AS "typeKey"
      FROM entry_prices p
      JOIN entries e ON e.id = p.entry_id
      JOIN content_types ct ON ct.id = e.content_type_id
     WHERE p.price_list_id IS NULL
       AND p.product_unit_id IS NULL
       AND (p.valid_from IS NULL OR p.valid_from <= ${at})
       AND (p.valid_to IS NULL OR p.valid_to > ${at})
       AND e.deleted_at IS NULL
       ${page.after === undefined ? Prisma.empty : Prisma.sql`AND p.id > ${page.after}`}
     ORDER BY p.id ASC
     LIMIT ${page.take}
  `);
  if (rows.length === 0) return [];

  // Terms in one batched query rather than one per entry: the sampler walks the
  // whole catalogue, and an N+1 here is the shape that looks fine against a
  // seed and falls over against a shop.
  const entryIds = [...new Set(rows.map((row) => row.entryId))];
  const edges = await prisma.entryTerm.findMany({
    where: { entryId: { in: entryIds } },
    select: { entryId: true, termId: true },
  });
  const termsByEntry = new Map<string, string[]>();
  for (const edge of edges) {
    const list = termsByEntry.get(edge.entryId) ?? [];
    list.push(edge.termId);
    termsByEntry.set(edge.entryId, list);
  }

  return rows.map((row) => ({ ...row, termIds: termsByEntry.get(row.entryId) ?? [] }));
}

/** Campaigns that could be in force, loaded once for a whole sampling pass. */
export function loadActiveCampaigns(at: Date) {
  return prisma.campaign.findMany({
    where: {
      isActive: true,
      AND: [
        { OR: [{ startsAt: null }, { startsAt: { lte: at } }] },
        { OR: [{ endsAt: null }, { endsAt: { gt: at } }] },
      ],
    },
  });
}
