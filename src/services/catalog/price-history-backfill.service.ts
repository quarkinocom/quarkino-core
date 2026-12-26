import { prisma } from "../../database/prisma.js";
import {
  loadActiveCampaigns,
  seedOpeningBar,
} from "../../repositories/catalog/price-history.repository.js";
import {
  eachPublicPrice,
  effectivePriceMinor,
  maxDiscountByType,
  priceDayKey,
  PRICE_PASS_BATCH_SIZE,
  type PriceSubject,
} from "./price-history.service.js";
import { getReportTimeZone } from "../settings/report-settings.js";

/**
 * The opening bar (M55 T55.1c, #556).
 *
 * ## What this is for
 *
 * A price series cannot be backfilled — the old amount was overwritten in place
 * and exists nowhere. **The present can be.** Without this, an entry's series
 * begins on the day somebody happens to edit its price, so a catalogue whose
 * prices are stable and correct has no history at all, and the report added in
 * T55.3 shows a shop that apparently never sold anything.
 *
 * ## Why it is a script and not a data migration
 *
 * Every migration in `prisma/migrations` is DDL. A row-writing migration would
 * be the only one, and it would be wrong in three ways here:
 *
 * - It runs on a **fresh** database too, where it would seed opening bars for
 *   whatever the seed script planted — inventing a price history for a demo
 *   catalogue, in the one place nobody would look for it.
 * - It runs **once, at deploy**, on the data that happened to exist that second.
 *   A shop whose catalogue is imported the following morning gets nothing, and
 *   there is no supported way to make a migration run again.
 * - It cannot be **dry-run**, and the M40 invoice backfill established that a
 *   run which writes durable records is read with the owner first.
 *
 * So this follows `backfill.service.ts` + `scripts/backfill-invoices.ts`
 * exactly: a service holding the decision, a thin script holding the arguments,
 * and an `npm run` entry. Being a script it can be forgotten — which AC1 makes
 * survivable, since running it twice is the same as running it once, and the
 * 6-hourly sampler closes the gap from its next tick either way.
 *
 * ## A derived bar is not marked with a flag, and that is deliberate
 *
 * The obvious move is a `derived boolean` column. It would be a lie within
 * hours: the row is an OHLC bar that the day's real writes fold INTO, so a bar
 * seeded at 09:00 and observed at 09:05 would still be flagged derived while
 * holding a genuine close. What actually says "nobody watched this" is
 * `samples = 1` with `first_observed_at = last_observed_at`, which stops being
 * true precisely when it stops being true.
 *
 * `first_observed_at` is the instant the backfill ran and is **never**
 * backdated. A bar claiming to have observed a price on a day this code did not
 * exist is a false record, and it would be indistinguishable from a real one
 * afterwards.
 */

export interface OpeningBarOptions {
  /** Report what would be written, and write nothing. */
  dryRun?: boolean;
  /** The instant the opening bars are observed at. Defaults to now. */
  at?: Date;
  /** Rows per query. */
  batchSize?: number;
}

export interface OpeningBarResult {
  /** The civil day, in the report time zone, the bars were written for. */
  day: string;
  /** Public authored prices considered. */
  scanned: number;
  /** Bars created. */
  written: number;
  /** Prices whose bar already existed — a real observation outranks this one. */
  skipped: number;
  /** Prices in a currency the shop no longer has a row for. */
  unpriceable: number;
  dryRun: boolean;
}

/**
 * Seed today's bar for every currently priced entry.
 *
 * Not one transaction: it is a sweep, each row is independent, and holding a
 * transaction across a whole catalogue would take a lock that buys nothing. A
 * run that dies halfway leaves the bars it wrote, which is exactly the state a
 * re-run expects.
 */
export async function backfillOpeningBars(
  options: OpeningBarOptions = {},
): Promise<OpeningBarResult> {
  const at = options.at ?? new Date();
  const dryRun = options.dryRun === true;
  const timeZone = await getReportTimeZone();
  const day = priceDayKey(at, timeZone);

  const [campaigns, currencies] = await Promise.all([
    loadActiveCampaigns(at),
    prisma.currency.findMany(),
  ]);
  const currencyByCode = new Map(currencies.map((c) => [c.code, c]));

  const result: OpeningBarResult = {
    day,
    scanned: 0,
    written: 0,
    skipped: 0,
    unpriceable: 0,
    dryRun,
  };

  const maxDiscount = maxDiscountByType();
  for await (const row of eachPublicPrice(at, options.batchSize ?? PRICE_PASS_BATCH_SIZE)) {
    result.scanned += 1;
    const currency = currencyByCode.get(row.currencyCode);
    if (!currency) {
      // The foreign key makes this impossible in practice; counting it rather
      // than ignoring it means a dry run that reports it is telling the truth.
      result.unpriceable += 1;
      continue;
    }

    const subject: PriceSubject = {
      entryId: row.entryId,
      typeKey: row.typeKey,
      termIds: row.termIds,
    };
    const effectiveMinor = effectivePriceMinor(
      row.amountMinor,
      campaigns,
      subject,
      currency,
      at,
      await maxDiscount(row.typeKey),
    );

    if (dryRun) {
      // A dry run cannot know whether the insert would conflict without asking,
      // and asking is a cheap indexed lookup on the same key the insert uses.
      const existing = await prisma.entryPriceHistory.count({
        where: {
          entryId: row.entryId,
          currencyCode: row.currencyCode,
          day: new Date(`${day}T00:00:00.000Z`),
        },
      });
      if (existing > 0) result.skipped += 1;
      else result.written += 1;
      continue;
    }

    const inserted = await seedOpeningBar({
      entryId: row.entryId,
      currencyCode: row.currencyCode,
      day,
      listMinor: row.amountMinor,
      effectiveMinor,
      at,
    });
    if (inserted > 0) result.written += 1;
    else result.skipped += 1;
  }

  return result;
}
