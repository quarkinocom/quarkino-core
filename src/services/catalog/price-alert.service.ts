import { prisma } from "../../database/prisma.js";
import { notify } from "../notifications/notify.js";
import { priceDayKey } from "./price-history.service.js";
import { getReportTimeZone } from "../settings/report-settings.js";
import { logger } from "../../lib/logger.js";
import { Prisma } from "../../generated/prisma/client.js";
import { formatAmountForMessage } from "../currency/format-amount.js";

/**
 * What a person's own list tells them (M55 T55.5, #556, D-6, D-7).
 *
 * The wishlist is the clearest demand signal a catalogue produces and until now
 * it produced nothing: `UserRelation` recorded the favourite and no code ever
 * read it back.
 *
 * ## The comparison is CLOSE to CLOSE, between days (AC4)
 *
 * The bar T55.1b writes carries the day's low as well as its close, so a price
 * that fell to €80 at eleven and was back at €100 by noon is visible — and
 * alerting on it would tell a hundred people about a price nobody could buy at.
 * So the comparison is this day's close against the PREVIOUS BAR's close, which
 * is a price the shop actually stood behind at the end of a period.
 *
 * "The previous bar" and not "yesterday": a series is sparse by design (T55.3
 * AC3), and a product repriced on Monday and again on Friday has no Thursday
 * bar to be missing.
 *
 * ## Detection is a SWEEP, never the price write (AC11)
 *
 * A price edit that fanned out to every favouriter would put an unbounded send
 * on an operator's request. This runs on the same repeatable queue the price
 * sampler rides, reads the bars that already exist, and enqueues one delivery
 * per recipient through `notify()` — which is where the fan-out already belongs.
 *
 * ## Idempotence is derived, not read (AC3)
 *
 * The dedupe key is `(event, entryId, day)` and `notify()` combines it with the
 * recipient, so re-running the sweep for one day collapses onto the deliveries
 * it already made. A prior read — "have we told them yet" — would be a check
 * with a race in it, and a re-send is the failure a recipient notices.
 */

/** How many favouriters one query of the fan-out loads. */
export const ALERT_BATCH_SIZE = 200;

/** One price that fell between two bars. */
export interface PriceDrop {
  entryId: string;
  currencyCode: string;
  oldMinor: number;
  newMinor: number;
}

/** What one sweep did, for the log line and for the tests. */
export interface PriceAlertReport {
  day: string;
  drops: number;
  notified: number;
}

/**
 * Every entry whose latest bar closed below the bar before it.
 *
 * One query rather than one per entry: `DISTINCT ON` takes each series' most
 * recent earlier bar, which is the definition of "the previous close" for a
 * sparse series.
 */
export async function findPriceDrops(day: string): Promise<PriceDrop[]> {
  return prisma.$queryRaw<PriceDrop[]>(Prisma.sql`
    WITH today AS (
      SELECT entry_id, currency_code, effective_close_minor
        FROM entry_price_history
       WHERE day = ${day}::date
    ), previous AS (
      SELECT DISTINCT ON (entry_id, currency_code)
             entry_id, currency_code, effective_close_minor
        FROM entry_price_history
       WHERE day < ${day}::date
       ORDER BY entry_id, currency_code, day DESC
    )
    SELECT t.entry_id AS "entryId",
           t.currency_code AS "currencyCode",
           p.effective_close_minor AS "oldMinor",
           t.effective_close_minor AS "newMinor"
      FROM today t
      JOIN previous p
        ON p.entry_id = t.entry_id AND p.currency_code = t.currency_code
     WHERE t.effective_close_minor < p.effective_close_minor
     ORDER BY t.entry_id, t.currency_code
  `);
}

/** Somebody who keeps this entry on a list, and can still be written to. */
interface Favouriter {
  userId: string;
  email: string;
  locale: string;
}

/**
 * Who favourited this entry, a page at a time.
 *
 * `target_type = 'entry'` is the closed vocabulary doing its job (AC9): a
 * favourite on anything else cannot reach a price alert, because the filter is
 * in the query rather than in a check somebody downstream might skip.
 *
 * A deleted or disabled account is excluded here. An ERASED one needs no
 * exclusion — `UserRelation` is `erase: "delete"`, so the favourite is already
 * gone (AC8) — and the predicate is kept anyway, because a guard that depends
 * on another subsystem having run is a guard with a schedule attached.
 */
async function favouritersOf(entryId: string, after: string | undefined): Promise<Favouriter[]> {
  return prisma.$queryRaw<Favouriter[]>(Prisma.sql`
    SELECT u.id AS "userId", u.email, u.locale
      FROM user_relations r
      JOIN users u ON u.id = r.user_id
     WHERE r.target_type = 'entry'
       AND r.type = 'favourite'
       AND r.target_id = ${entryId}
       AND u.deleted_at IS NULL
       AND u.status = 'ACTIVE'
       -- A phone-only account has no address these email-only alerts can use
       -- (#240). Filtered here, so the email stays a string and one such
       -- account cannot end the sweep for everybody after it.
       AND u.email IS NOT NULL
       ${after === undefined ? Prisma.empty : Prisma.sql`AND u.id > ${after}`}
     ORDER BY u.id ASC
     LIMIT ${ALERT_BATCH_SIZE}
  `);
}

/** Every favouriter of an entry, bounded per query rather than loaded at once. */
async function* eachFavouriter(entryId: string): AsyncGenerator<Favouriter> {
  let after: string | undefined;
  for (;;) {
    const page = await favouritersOf(entryId, after);
    if (page.length === 0) return;
    for (const row of page) yield row;
    if (page.length < ALERT_BATCH_SIZE) return;
    after = page[page.length - 1]?.userId;
  }
}

/** The entry's own title, for the message. */
async function titleOf(entryId: string): Promise<string | null> {
  const entry = await prisma.entry.findFirst({
    where: { id: entryId, deletedAt: null },
    select: { title: true },
  });
  return entry?.title ?? null;
}

/** Minor units as a plain decimal — the template and the locale do the rest. */
function asDecimal(minor: number, minorUnit: number): string {
  return (minor / 10 ** minorUnit).toFixed(minorUnit);
}

async function minorUnitOf(currencyCode: string): Promise<number> {
  const currency = await prisma.currency.findUnique({ where: { code: currencyCode } });
  return currency?.minorUnit ?? 2;
}

/**
 * Tell everybody who favourited something that it got cheaper.
 *
 * Runs off the request path. Returns what it did rather than logging only, so a
 * test can assert the count and the caller can log one line.
 */
export async function alertFavouritesOfPriceDrops(
  at: Date = new Date(),
): Promise<PriceAlertReport> {
  const timeZone = await getReportTimeZone();
  const day = priceDayKey(at, timeZone);
  const drops = await findPriceDrops(day);

  let notified = 0;
  for (const drop of drops) {
    const title = await titleOf(drop.entryId);
    // No title means no entry — deleted between the bar and the sweep. There is
    // nothing to name in the message, so there is nothing to send.
    if (!title) continue;
    const minorUnit = await minorUnitOf(drop.currencyCode);

    for await (const person of eachFavouriter(drop.entryId)) {
      try {
        await notify(
          "catalog.favourite_price_drop",
          {
            product: title,
            formattedOldPrice: await formatAmountForMessage(drop.oldMinor, drop.currencyCode),
            formattedNewPrice: await formatAmountForMessage(drop.newMinor, drop.currencyCode),
            oldPrice: asDecimal(drop.oldMinor, minorUnit),
            newPrice: asDecimal(drop.newMinor, minorUnit),
            currency: drop.currencyCode,
            url: `/products/${drop.entryId}`,
          },
          {
            user: person.email,
            locale: person.locale,
            // (event, entry, day) — combined with the recipient by `notify`,
            // which is what makes a re-run of the sweep collapse (AC3).
            dedupeKey: `price-drop:${drop.entryId}:${day}`,
          },
        );
        notified += 1;
      } catch (err) {
        // One recipient's failure must not cost the rest of the sweep its day.
        logger.warn({ err, entryId: drop.entryId }, "could not alert a favouriter of a price drop");
      }
    }
  }

  return { day, drops: drops.length, notified };
}

/**
 * Every unit that CAME BACK inside the window — a transition, not a level.
 *
 * The ledger is what makes this answerable. A unit with stock now says nothing
 * about whether it ever ran out, and alerting on the level would tell everybody
 * about everything on the first sweep. So the quantity BEFORE the window's
 * movements is reconstructed — `quantity - sum(movements since)` — and a unit
 * qualifies only if that was zero or below and it is positive now.
 *
 * `stock_movements` is append-only and indexed on `(product_unit_id,
 * occurred_at)`, which is exactly this query's shape.
 */
export async function findRestockedUnits(since: Date): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ productUnitId: string }[]>(Prisma.sql`
    SELECT m.product_unit_id AS "productUnitId"
      FROM stock_movements m
      JOIN product_units pu ON pu.id = m.product_unit_id
     WHERE m.occurred_at >= ${since}
     GROUP BY m.product_unit_id, pu.quantity
    HAVING pu.quantity > 0
       AND pu.quantity - SUM(m.quantity) <= 0
     ORDER BY m.product_unit_id
  `);
  return rows.map((row) => row.productUnitId);
}

/**
 * Tell favouriters that a unit's product is available again — except anybody
 * the waitlist is already writing to (AC6, D-7).
 *
 * **Deduplicated at the RECIPIENT, not per source.** One person may hold both a
 * favourite and a waitlist entry, and the waitlist wins because it is the
 * stronger promise: they asked in as many words, they are counted against the
 * stock, and their message says so. Sending both would be two emails about one
 * event, which is how a useful list gets switched off.
 *
 * The exclusion is by EMAIL rather than by account, because that is what a
 * waitlist entry is keyed on: the promise was made to an address, and an
 * account's email can change.
 */
export async function alertFavouritesOfRestock(productUnitId: string): Promise<number> {
  const unit = await prisma.productUnit.findUnique({
    where: { id: productUnitId },
    select: { id: true, quantity: true, translationGroupId: true },
  });
  if (!unit || unit.quantity <= 0) return 0;

  const entries = await prisma.entry.findMany({
    where: { translationGroupId: unit.translationGroupId, deletedAt: null },
    select: { id: true, title: true },
  });
  if (entries.length === 0) return 0;

  // Every address the waitlist still owes a message to, across every unit of
  // this product — not just the unit that restocked. A person waiting on the
  // 42 who favourited the product does not need both messages either.
  const waiting = await prisma.stockWaitlistEntry.findMany({
    where: {
      productUnit: { translationGroupId: unit.translationGroupId },
      purchasedAt: null,
      unsubscribedAt: null,
    },
    select: { email: true, userId: true },
  });
  // By address, and by account: an account may wait with no address of its own.
  const onTheWaitlist = new Set(
    waiting.flatMap((row) => (row.email ? [row.email.trim().toLowerCase()] : [])),
  );
  const waitingAccounts = new Set(waiting.flatMap((row) => (row.userId ? [row.userId] : [])));

  let notified = 0;
  for (const entry of entries) {
    for await (const person of eachFavouriter(entry.id)) {
      if (waitingAccounts.has(person.userId)) continue;
      if (onTheWaitlist.has(person.email.trim().toLowerCase())) continue;
      try {
        await notify(
          "catalog.favourite_back_in_stock",
          { product: entry.title, url: `/products/${entry.id}` },
          {
            user: person.email,
            locale: person.locale,
            dedupeKey: `favourite-restock:${entry.id}:${productUnitId}`,
          },
        );
        notified += 1;
      } catch (err) {
        logger.warn({ err, entryId: entry.id }, "could not alert a favouriter of a restock");
      }
    }
  }
  return notified;
}

/**
 * The whole sweep: what got cheaper, and what came back.
 *
 * One job rather than two, because they answer one question a person asked by
 * keeping a list, and a recipient who gets both in an hour should get them from
 * one pass rather than from two clocks that happen to agree.
 */
export async function sweepWatchlistAlerts(
  since: Date,
  at: Date = new Date(),
): Promise<PriceAlertReport & { restocked: number }> {
  const priceReport = await alertFavouritesOfPriceDrops(at);
  let restocked = 0;
  for (const unitId of await findRestockedUnits(since)) {
    restocked += await alertFavouritesOfRestock(unitId);
  }
  return { ...priceReport, restocked };
}
