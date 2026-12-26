import { isFeatureEnabled } from "../features/feature-flags.service.js";
import { findLatestExchangeRate } from "../../repositories/currency/currency.repository.js";
import { findApplicablePriceLists } from "../../repositories/commerce/customer-group.repository.js";
import { findEntryPricesForEntries } from "../../repositories/catalog/entry-price.repository.js";
import {
  findActiveCampaigns,
  findTermIdsForEntries,
} from "../../repositories/catalog/campaign.repository.js";
import { getCurrency, getDefaultCurrency } from "../currency/currency.service.js";
import { resolveSaleRules } from "../commerce/sale-rules/resolve.js";
import { maxCampaignDiscount } from "./campaign.js";
import {
  resolveCustomerGroup,
  type ResolvedCustomerGroup,
} from "../commerce/customer-group.service.js";
import {
  groupAuthoredByEntry,
  readBasePrice,
  resolvePrice,
  type PriceContext,
  type ResolvedPrice,
} from "./price-resolver.js";

/**
 * The DB-backed half of pricing (M29 T29.9): build a {@link PriceContext} once,
 * then resolve a whole page of entries against it.
 *
 * Everything expensive happens here, exactly once per request: the sale rules,
 * the currency registry (cached), the one exchange-rate lookup, and one query
 * for every authored price on the page. `resolvePrice` itself stays pure, so a
 * 24-product list adds **zero** per-row queries (AC9).
 */

export interface PriceContextInput {
  /** The shop content type whose rules apply (`pricing_enabled`, `currency_main`). */
  typeKey?: string;
  /** What the reader asked for; unknown or inactive codes raise 404/409. */
  currency?: string | null;
  /** Pinned explicitly (a preview); normally resolved from the buyer's group. */
  priceListId?: string | null;
  /**
   * The signed-in buyer. Their customer group — and through it their price
   * list — is resolved from this and NOTHING else: a group is never something
   * a client can assert (M29 T29.10 AC10).
   */
  userId?: string | null;
  /** Already-resolved group, when the caller has one (saves a query). */
  group?: ResolvedCustomerGroup;
  at?: Date;
}

/**
 * ISO 4217's own code for "no currency". Used when an instance has configured
 * none at all: prices still resolve from the base field exactly as they did
 * before M29, and the DTO is honest that nobody has said what they are in.
 */
const NO_CURRENCY = { code: "XXX", minorUnit: 2, symbol: "" };

/**
 * What a reader's prices depend on beside the entry, for the key of a shared
 * cache (#336): their customer group, or null when it is the one everybody has.
 */
export async function priceAudience(userId: string | null): Promise<string | null> {
  if (!userId) return null;
  const group = await resolveCustomerGroup(userId);
  return group.isDefault ? null : group.id;
}

/** Resolve the rules, the currencies and the one rate a page needs. */
export async function buildPriceContext(input: PriceContextInput = {}): Promise<PriceContext> {
  const at = input.at ?? new Date();
  const rules = await resolveSaleRules(input.typeKey);
  const { values } = rules;

  // An explicitly requested currency must exist — an unknown code is a 404,
  // not a silent fallback to something the caller did not ask for.
  const requested = input.currency?.trim().toUpperCase();
  const requestedCurrency = requested ? await getCurrency(requested) : null;

  // The shop may pin its own transaction currency; otherwise the instance
  // default. Both degrade to `null` rather than throwing: a CMS-only instance
  // has no currencies at all, and its content reads must not fail for it.
  const pinned =
    typeof values.currency_main === "string" && values.currency_main.length > 0
      ? values.currency_main
      : null;
  const baseCurrency =
    (pinned ? await getCurrency(pinned).catch(() => null) : null) ??
    (await getDefaultCurrency().catch(() => null)) ??
    requestedCurrency ??
    NO_CURRENCY;
  const currency = requestedCurrency ?? baseCurrency;

  // Who the buyer is decides which price list applies — and, through the
  // group, how prices are displayed and whether tax is charged at all.
  const group = input.group ?? (await resolveCustomerGroup(input.userId));
  // Every list that applies, best first (F-470): the one a caller names, or all
  // the buyer's. The first prices an entry where it can, and the ones beneath
  // it price what the first does not. The base currency's come after the asked
  // one's (F-148): a list holds prices in its own currency only, so looked up in
  // the asked one alone, the buyer's base-currency list was never found and
  // they were shown the retail price, converted.
  const priceListIds: string[] = input.priceListId ? [input.priceListId] : [];
  if (!input.priceListId) {
    for (const code of new Set([currency.code, baseCurrency.code])) {
      const lists = await findApplicablePriceLists(group.id, code, at);
      priceListIds.push(...lists.map((list) => list.id));
    }
  }
  const priceListId = priceListIds[0];

  // Campaigns in force right now, read ONCE — resolution itself is pure, so a
  // page of cards costs this single query however many entries it has (AC9).
  // None at all while the feature is off (F-139): it closes the campaigns'
  // screens, and a sale nobody can reach to stop went on.
  const campaigns =
    values.campaigns_enabled === false || !(await isFeatureEnabled("coupons"))
      ? []
      : await findActiveCampaigns(at);

  let rate: PriceContext["rate"] = null;
  if (currency.code !== baseCurrency.code) {
    const row = await findLatestExchangeRate(baseCurrency.code, currency.code, at);
    if (row) rate = { value: row.rate.toString(), at: row.effectiveAt };
  }

  return {
    currency,
    baseCurrency,
    rate,
    ...(priceListId ? { priceListId, priceListIds } : {}),
    group,
    campaigns,
    maxCampaignDiscountBps: maxCampaignDiscount(values),
    at,
    pricingEnabled: values.pricing_enabled !== false,
    saleEnabled: rules.enabled,
  };
}

/**
 * The single-entry read path (a product page, a public entry). Skips the price
 * query entirely for content that cannot have one — an article costs nothing
 * beyond the cached rules read.
 */
export async function resolvePriceForRead(
  typeKey: string,
  entry: PricedEntry,
  currency?: string | null,
  userId?: string | null,
): Promise<ResolvedPrice | null> {
  const hasBasePrice = readBasePrice(entry.data).amountMinor !== null;
  const ctx = await buildPriceContext({
    typeKey,
    ...(currency ? { currency } : {}),
    ...(userId ? { userId } : {}),
  });
  if (!ctx.pricingEnabled) return null;
  if (!hasBasePrice && !ctx.saleEnabled) return null;
  return resolvePriceFor({ ...entry, typeKey }, ctx);
}

/** The public DTO shape for a resolved price. */
export function toPublicPrice(price: ResolvedPrice) {
  return {
    amountMinor: price.amountMinor,
    compareAtMinor: price.compareAtMinor,
    currency: {
      code: price.currency.code,
      minorUnit: price.currency.minorUnit,
      symbol: price.currency.symbol ?? price.currency.code,
      symbolPosition: price.currency.symbolPosition ?? "BEFORE",
    },
    source: price.source,
    ...(price.approximate ? { approximate: true } : {}),
    transactionCurrency: price.transactionCurrency.code,
    // Present only on a converted price, and that is the point: it is the one
    // kind of price whose accuracy depends on something that goes stale (#980).
    ...(price.rateUsedAt ? { rateUsedAt: price.rateUsedAt.toISOString() } : {}),
    onSale: price.onSale,
    displayMode: price.displayMode,
    ...(price.campaign
      ? {
          campaign: {
            key: price.campaign.campaignKey,
            badgeLabel: price.campaign.badgeLabel,
            originalMinor: price.campaign.originalMinor,
            endsAt: price.campaign.endsAt?.toISOString() ?? null,
          },
        }
      : {}),
    ...(price.priceListId ? { priceListId: price.priceListId } : {}),
  };
}

export interface PricedEntry {
  id: string;
  data: Record<string, unknown>;
  /** The entry's content-type key, for CONTENT_TYPE-scoped campaigns (T29.11). */
  typeKey?: string;
  /**
   * One of the product's variants (M79 T79.5): its own authored price wins over
   * the product's, and everything layered on an authored price (list, group,
   * campaign) applies to it the same way.
   */
  productUnitId?: string;
  /** The key this price comes back under; the entry's id where it is left out. */
  key?: string;
}

/**
 * Resolve prices for a page of entries in one query. Entries with nothing to
 * show are simply absent from the map — never present with a zero.
 */
export async function resolvePricesFor(
  entries: PricedEntry[],
  ctx: PriceContext,
): Promise<Map<string, ResolvedPrice>> {
  const out = new Map<string, ResolvedPrice>();
  if (entries.length === 0 || !ctx.pricingEnabled) return out;

  // Both the requested currency and the base one: the base rows are what a
  // conversion (and the "authored only in the base currency" case) reads.
  const codes = [...new Set([ctx.currency.code, ctx.baseCurrency.code])];
  const rows = await findEntryPricesForEntries(
    entries.map((entry) => entry.id),
    codes,
    ctx.priceListIds ?? ctx.priceListId ?? null,
  );
  const byEntry = groupAuthoredByEntry(rows);

  // One more batched query, and only when a TERM-scoped campaign could use it.
  const needsTerms = (ctx.campaigns ?? []).some((campaign) => campaign.scope === "TERM");
  const withTerms: PriceContext = needsTerms
    ? { ...ctx, termsByEntry: await findTermIdsForEntries(entries.map((entry) => entry.id)) }
    : ctx;

  for (const entry of entries) {
    const ctxForEntry: PriceContext =
      entry.productUnitId === undefined
        ? withTerms
        : { ...withTerms, productUnitId: entry.productUnitId };
    const price = resolvePrice(entry.data, byEntry.get(entry.id) ?? [], ctxForEntry, {
      entryId: entry.id,
      ...(entry.typeKey === undefined ? {} : { typeKey: entry.typeKey }),
    });
    if (price) out.set(entry.key ?? entry.id, price);
  }
  return out;
}

/** The single-entry convenience — still one query, for a product page. */
export async function resolvePriceFor(
  entry: PricedEntry,
  ctx: PriceContext,
): Promise<ResolvedPrice | null> {
  return (await resolvePricesFor([entry], ctx)).get(entry.id) ?? null;
}
