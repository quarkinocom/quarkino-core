import { applyCampaigns, maxCampaignDiscount, type ResolvedCampaign } from "./campaign.js";
import {
  foldPriceObservation,
  loadActiveCampaigns,
  loadPublicAuthoredPrices,
  type PriceHistoryClient,
  type PricedEntryRow,
  type PricePage,
} from "../../repositories/catalog/price-history.repository.js";
import { prisma } from "../../database/prisma.js";
import { civilDayKey } from "../reports/period.js";
import { getReportTimeZone } from "../settings/report-settings.js";
import { logger } from "../../lib/logger.js";
import { resolveSaleRules } from "../commerce/sale-rules/resolve.js";
import type { MoneyCurrency } from "../../lib/money/money.js";

/**
 * Recording what a thing cost (M55 T55.1b, #556).
 *
 * ## Two writers, one bar, and why neither is enough alone
 *
 * **A price WRITE folds immediately**, inside the writer's own transaction. That
 * is exact: it sees every value the shop actually set, including one that was
 * set and set back inside an hour. A price that moved 1200 → 900 → 1200 before
 * lunch leaves a bar whose `low` is 900 and whose open and close are both 1200,
 * and no amount of later sampling can recover that — by the time any sampler
 * looks, nothing has changed.
 *
 * **A daily SAMPLE folds what no write causes.** A campaign starting at nine and
 * ending at five moves the effective price twice without touching a row, and a
 * quiet catalogue would otherwise have no bar at all for the day. The sample is
 * what makes an unchanged price a fact rather than an absence.
 *
 * `samples` on the row says how many observations it rests on, so a reader can
 * tell a bar somebody moved from a bar nobody touched.
 *
 * ## What is recorded, and what is deliberately not
 *
 * The PUBLIC price: no price list, no per-unit override (D-1). Two figures — the
 * authored price, and the same price after campaigns. The second is the one that
 * answers "did the discount work"; the first is the one that answers "what is
 * this normally", and a single series would answer one and leave a reader
 * guessing which.
 *
 * ## A deleted price records nothing
 *
 * Removing a price does not fold a zero. A product that is no longer priced in a
 * currency has no price, which is not the same as a price of nothing, and a bar
 * closing at zero would be read as a giveaway by every chart that drew it. The
 * series simply stops, and a gap in a sparse series already means "no
 * observation" (T55.3 AC3).
 */

/** The civil day in the report time zone, `YYYY-MM-DD`. */
export function priceDayKey(at: Date, timeZone: string): string {
  return civilDayKey(at, timeZone);
}

/** What the caller knows about the entry whose price moved. */
export interface PriceSubject {
  entryId: string;
  /** The entry's content-type key — a campaign may be scoped to one. */
  typeKey: string;
  /** Term ids on the entry — a campaign may be scoped to a term. */
  termIds: string[];
}

/**
 * The campaign-effective price for one authored amount.
 *
 * Pure, over campaigns the caller has already loaded, so a sampling pass over a
 * whole catalogue loads them once. `applyCampaigns` returns null when none
 * applies — which is the honest "no sale" and becomes an effective price equal
 * to the authored one, not a missing figure.
 */
export function effectivePriceMinor(
  listMinor: number,
  campaigns: readonly ResolvedCampaign[],
  subject: PriceSubject,
  currency: MoneyCurrency,
  at: Date,
  maxDiscountBps: number,
): number {
  const effect = applyCampaigns(
    listMinor,
    campaigns as ResolvedCampaign[],
    { entryId: subject.entryId, typeKey: subject.typeKey, termIds: subject.termIds },
    currency,
    at,
    maxDiscountBps,
  );
  return effect ? effect.amountMinor : listMinor;
}

/**
 * The most stacked campaigns may take off a thing of each type, read once per
 * type for a pass over the catalogue (#268).
 */
export function maxDiscountByType(): (typeKey: string) => Promise<number> {
  const read = new Map<string, Promise<number>>();
  return (typeKey) => {
    const known =
      read.get(typeKey) ??
      resolveSaleRules(typeKey).then(({ values }) => maxCampaignDiscount(values));
    read.set(typeKey, known);
    return known;
  };
}

/** Everything the fold needs that the caller already has in hand. */
export interface ObservePriceInput {
  entryId: string;
  currencyCode: string;
  /** The authored amount that was just written, in integer minor units. */
  listMinor: number;
  at?: Date;
}

/**
 * Record one authored price against its day's bar.
 *
 * **Takes the caller's client**, so an admin edit and its history row commit or
 * fail together (AC12). The alternative — enqueueing the fold — would make a
 * history failure invisible and lose the one thing this feature exists to
 * capture, since the old price is overwritten in place and cannot be read back.
 *
 * The campaign lookup is deliberately narrow: campaigns in force at `at`, which
 * is a handful of rows on an indexed predicate, and the entry's own type key and
 * terms. It costs a price write three small reads and buys the effective series.
 */
export async function observePrice(
  client: PriceHistoryClient,
  input: ObservePriceInput,
  timeZone: string,
): Promise<void> {
  const at = input.at ?? new Date();

  const [entry, currency] = await Promise.all([
    client.entry.findUnique({
      where: { id: input.entryId },
      select: { id: true, contentType: { select: { key: true } } },
    }),
    client.currency.findUnique({ where: { code: input.currencyCode } }),
  ]);
  // Neither absence is an error the price write should fail on: the foreign
  // keys already refuse both, so reaching here means the row was deleted
  // concurrently, and losing one observation is the right cost.
  if (!entry || !currency) return;

  const [terms, campaigns] = await Promise.all([
    client.entryTerm.findMany({ where: { entryId: input.entryId }, select: { termId: true } }),
    client.campaign.findMany({
      where: {
        isActive: true,
        AND: [
          { OR: [{ startsAt: null }, { startsAt: { lte: at } }] },
          { OR: [{ endsAt: null }, { endsAt: { gt: at } }] },
        ],
      },
    }),
  ]);

  const subject: PriceSubject = {
    entryId: input.entryId,
    typeKey: entry.contentType.key,
    termIds: terms.map((t) => t.termId),
  };
  const effectiveMinor = effectivePriceMinor(
    input.listMinor,
    campaigns,
    subject,
    currency,
    at,
    await maxDiscountByType()(subject.typeKey),
  );

  await foldPriceObservation(client, {
    entryId: input.entryId,
    currencyCode: input.currencyCode,
    day: priceDayKey(at, timeZone),
    listMinor: input.listMinor,
    effectiveMinor,
    at,
  });
}

/** How many priced rows one query of a catalogue-wide pass loads. */
export const PRICE_PASS_BATCH_SIZE = 500;

/**
 * Every public authored price, a page at a time.
 *
 * Both catalogue-wide passes — the sampler and the opening-bar backfill — walk
 * this, so the bound on memory is stated once and neither can be the one that
 * forgot it (T55.1c AC5).
 */
export async function* eachPublicPrice(
  at: Date,
  batchSize: number = PRICE_PASS_BATCH_SIZE,
): AsyncGenerator<PricedEntryRow> {
  let after: string | undefined;
  for (;;) {
    const page: PricePage = { take: batchSize, ...(after === undefined ? {} : { after }) };
    const rows = await loadPublicAuthoredPrices(at, page);
    if (rows.length === 0) return;
    for (const row of rows) yield row;
    if (rows.length < batchSize) return;
    after = rows[rows.length - 1]?.priceId;
  }
}

/** What one sampling pass did, for the log line and for the tests. */
export interface PriceSampleReport {
  observed: number;
  day: string;
}

/**
 * Fold today's public price for every priced entry.
 *
 * This is the half that catches what no write causes. It re-observes prices
 * that did not move, which is the point: a campaign that started at nine
 * changes the effective price with no row touched anywhere, and a day with no
 * bar at all cannot be told apart from a day the shop was closed.
 *
 * Not transactional, and deliberately: it is a sweep over the catalogue, each
 * fold is idempotent in its figures, and holding one transaction across the
 * whole shop to gain nothing would be a lock nobody needs.
 */
export async function samplePricesForDay(at: Date = new Date()): Promise<PriceSampleReport> {
  const timeZone = await getReportTimeZone();
  const day = priceDayKey(at, timeZone);

  const [campaigns, currencies] = await Promise.all([
    loadActiveCampaigns(at),
    prisma.currency.findMany(),
  ]);
  const currencyByCode = new Map(currencies.map((c) => [c.code, c]));

  const maxDiscount = maxDiscountByType();

  let observed = 0;
  for await (const row of eachPublicPrice(at)) {
    const currency = currencyByCode.get(row.currencyCode);
    if (!currency) continue;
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
    try {
      await foldPriceObservation(prisma, {
        entryId: row.entryId,
        currencyCode: row.currencyCode,
        day,
        listMinor: row.amountMinor,
        effectiveMinor,
        at,
      });
      observed += 1;
    } catch (err) {
      // One entry's bar failing must not cost the rest of the catalogue its
      // day. The loss is one observation, and the next pass folds it.
      logger.warn({ err, entryId: row.entryId }, "could not fold a price observation");
    }
  }

  return { observed, day };
}
