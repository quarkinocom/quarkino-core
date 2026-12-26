import { Money, type MoneyCurrency } from "../../lib/money/money.js";
import {
  applyCampaigns,
  maxCampaignDiscount,
  type CampaignEffect,
  type ResolvedCampaign,
} from "./campaign.js";
import type { EntryPrice } from "../../generated/prisma/client.js";
import { PRICE_ADJUST } from "../../modules/commerce/public/filter-points.js";
import { applyValueFilters, hasValueFilters } from "../value-filters/registry.js";

/**
 * What a thing costs (M29 T29.9) — the ONE seam every price read goes through.
 *
 * Before this, a price was `data.price_cents`: a bare integer with an implied
 * currency, an implied minor unit of 2, and no way to say "in Japan we charge
 * ¥18,000, not whatever today's rate rounds to". Now a price is resolved, and
 * the answer says where it came from:
 *
 *   price list (T29.10) → authored for this currency → base converted → base
 *
 * Two properties this is built for:
 *
 *  - **An authored price is never overridden by arithmetic.** If the shop has
 *    stated a USD price, `?currency=USD` returns exactly that — `source:
 *    "authored"`, no `approximate` flag. Conversion is the fallback, and it is
 *    always marked, because a converted price is a display courtesy, not an
 *    offer (decision D29.3).
 *  - **It is pure and batched.** Resolution takes the rows the caller already
 *    loaded, so a 24-product page costs one price query and one rate lookup,
 *    not 24 of each.
 */

export type PriceSource = "price_list" | "authored" | "converted" | "base";

export interface ResolvedPrice {
  /** Integer minor units of {@link currency}. */
  amountMinor: number;
  /** The struck-through "was" price, when one is authored. */
  compareAtMinor: number | null;
  currency: MoneyCurrency;
  source: PriceSource;
  /** Set only for a converted price — never for one the shop actually stated. */
  approximate?: true;
  /** Which price list produced it (T29.10). */
  priceListId?: string;
  onSale: boolean;
  /**
   * The currency the sale would actually TRANSACT in. Equal to `currency` for
   * an authored or base price; for a converted one it is the base currency,
   * because converting for display never changes what is charged.
   */
  transactionCurrency: MoneyCurrency;
  /** When the conversion rate was observed — so a stale price is explainable. */
  rateUsedAt?: Date;
  /**
   * How the buyer's group wants prices shown: gross-first (a consumer shop) or
   * net + tax separately (B2B). Carried on the price so a DTO never has to
   * re-derive it (M29 T29.10 AC6).
   */
  displayMode: "INCLUSIVE" | "EXCLUSIVE";
  /** Present when a campaign reduced this price (M29 T29.11). */
  campaign?: CampaignEffect;
}

/** Everything resolution needs, prepared ONCE for a whole page of entries. */
export interface PriceContext {
  /** What the reader asked to see. */
  currency: MoneyCurrency;
  /** The instance default — the currency `data.price_cents` is denominated in. */
  baseCurrency: MoneyCurrency;
  /** base → requested, resolved once. Null when the pair has no rate. */
  rate: { value: string; at: Date } | null;
  /** The buyer's first (highest-priority) price list. */
  priceListId?: string;
  /**
   * Every price list the buyer has, in priority order (F-470). The first that
   * has a price for the entry wins, so a short list no longer hides the one
   * beneath it. Absent means just `priceListId`.
   */
  priceListIds?: readonly string[];
  at: Date;
  /** From the `pricing_enabled` sale rule; false hides every price. */
  pricingEnabled: boolean;
  /** Whether the content type is a shop type at all (`config.sale.enabled`). */
  saleEnabled: boolean;
  /** The buyer's resolved commercial identity (M29 T29.10). */
  group?: { key: string; taxExempt: boolean; priceDisplayMode: "INCLUSIVE" | "EXCLUSIVE" };
  /** Campaigns in force right now, loaded once for the whole page (T29.11). */
  campaigns?: ResolvedCampaign[];
  /** The most stacked campaigns may take off together, in basis points (#268). */
  maxCampaignDiscountBps?: number;
  /** Term ids per entry, for TERM-scoped campaigns — one batched query. */
  termsByEntry?: Map<string, string[]>;
  /**
   * The unit being priced (M38 T38.1c). Absent means the product itself, which
   * is what every caller meant before units existed — so an unchanged caller
   * resolves exactly the price it always did.
   */
  productUnitId?: string;
}

/** A price row as the resolver consumes it (the Prisma row satisfies this). */
export type AuthoredPrice = Pick<
  EntryPrice,
  | "currencyCode"
  | "priceListId"
  | "amountMinor"
  | "compareAtMinor"
  | "validFrom"
  | "validTo"
  | "productUnitId"
>;

/** Read the legacy base fields off an entry's jsonb data. */
export function readBasePrice(data: Record<string, unknown>): {
  amountMinor: number | null;
  compareAtMinor: number | null;
} {
  const int = (value: unknown): number | null =>
    typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
  return { amountMinor: int(data.price_cents), compareAtMinor: int(data.compare_at_cents) };
}

/** In force at `at`; an open-ended window is always in force. */
function inWindow(row: AuthoredPrice, at: Date): boolean {
  if (row.validFrom && row.validFrom.getTime() > at.getTime()) return false;
  if (row.validTo && row.validTo.getTime() <= at.getTime()) return false;
  return true;
}

/**
 * The best row for one (currency, price list) pair.
 *
 * Since M38 T38.1c a price row may belong to a UNIT as well as to the product.
 * A unit's own row wins; otherwise the product's row (`productUnitId = null`)
 * applies, which is what every row meant before units existed. The unit is
 * therefore a fourth dimension on the SAME layering rather than a second
 * pricing mechanism beside it — a unit override still gets its price list, its
 * effective window and its campaigns.
 */
function pick(
  rows: AuthoredPrice[],
  currencyCode: string,
  priceListId: string | null,
  at: Date,
  productUnitId?: string,
): AuthoredPrice | undefined {
  const matches = rows.filter(
    (row) =>
      row.currencyCode === currencyCode &&
      (row.priceListId ?? null) === priceListId &&
      inWindow(row, at),
  );
  if (productUnitId) {
    const own = matches.find((row) => row.productUnitId === productUnitId);
    if (own) return own;
  }
  // `?? null` for the same reason `priceListId` uses it above: a caller that
  // does not know about units at all passes a row without the field, and that
  // row means the price of the PRODUCT — which is what it has always meant.
  return matches.find((row) => (row.productUnitId ?? null) === null);
}

const onSaleOf = (amountMinor: number, compareAtMinor: number | null): boolean =>
  compareAtMinor !== null && compareAtMinor > amountMinor;

/**
 * Resolve one entry's price. `null` means there is no price to show at all —
 * either the type does not sell (`pricing_enabled = false`) or nothing is
 * authored and no base price exists. A caller must treat `null` as "not for
 * sale", never as zero.
 *
 * The last step is `commerce.price.adjust` (M76 T76.4): the handlers a module
 * contributes, after the price list and the campaigns and before tax and any
 * coupon. With none composed, the price is returned as the chain settled it.
 */
export function resolvePrice(
  data: Record<string, unknown>,
  authored: AuthoredPrice[],
  ctx: PriceContext,
  /** Identifies the thing being priced, for campaign targeting (T29.11). */
  subject?: { entryId: string; typeKey?: string },
): ResolvedPrice | null {
  const settled = resolveBeforeCampaigns(data, authored, ctx);
  if (!settled) return null;
  return adjusted(subject ? withCampaigns(settled, subject, ctx) : settled, subject, ctx);
}

/** The price as the modules' handlers leave it: the amounts only, never the currency. */
function adjusted(
  price: ResolvedPrice,
  subject: { entryId: string; typeKey?: string } | undefined,
  ctx: PriceContext,
): ResolvedPrice {
  // Nothing is built for a point with no handler: a page of prices pays one
  // lookup each, and no more (AC5).
  if (!hasValueFilters(PRICE_ADJUST)) return price;
  const amounts = { amountMinor: price.amountMinor, compareAtMinor: price.compareAtMinor };
  const next = applyValueFilters(PRICE_ADJUST, amounts, {
    entryId: subject?.entryId ?? null,
    typeKey: subject?.typeKey ?? null,
    productUnitId: ctx.productUnitId ?? null,
    currency: price.currency.code,
    transactionCurrency: price.transactionCurrency.code,
    source: price.source,
    priceListId: price.priceListId ?? null,
    groupKey: ctx.group?.key ?? null,
    campaignKey: price.campaign?.campaignKey ?? null,
    at: ctx.at.toISOString(),
  });
  if (next.amountMinor === price.amountMinor && next.compareAtMinor === price.compareAtMinor) {
    return price;
  }
  return {
    ...price,
    amountMinor: next.amountMinor,
    compareAtMinor: next.compareAtMinor,
    onSale: onSaleOf(next.amountMinor, next.compareAtMinor),
  };
}

/**
 * A campaign is applied to whatever the price list / authored / base chain
 * settled on — that IS the documented precedence:
 *
 *   price list → campaign → coupon
 *
 * The pre-campaign amount becomes the struck-through `compareAt`, so the card
 * shows the sale without anyone hand-authoring a "was" price.
 */
function withCampaigns(
  price: ResolvedPrice,
  subject: { entryId: string; typeKey?: string },
  ctx: PriceContext,
): ResolvedPrice {
  const campaigns = ctx.campaigns ?? [];
  if (campaigns.length === 0) return price;

  const effect = applyCampaigns(
    price.amountMinor,
    campaigns,
    {
      entryId: subject.entryId,
      ...(subject.typeKey === undefined ? {} : { typeKey: subject.typeKey }),
      termIds: ctx.termsByEntry?.get(subject.entryId) ?? [],
      priceListId: price.priceListId,
    },
    price.currency,
    ctx.at,
    ctx.maxCampaignDiscountBps ?? maxCampaignDiscount({}),
  );
  if (!effect || effect.amountMinor === price.amountMinor) return price;

  return {
    ...price,
    amountMinor: effect.amountMinor,
    // Keep an authored "was" price when it is higher than the pre-campaign one.
    compareAtMinor: Math.max(price.compareAtMinor ?? 0, effect.originalMinor),
    onSale: true,
    campaign: effect,
  };
}

/** The buyer's price lists, best first. */
function priceListsOf(ctx: PriceContext): readonly string[] {
  return ctx.priceListIds ?? (ctx.priceListId ? [ctx.priceListId] : []);
}

function resolveBeforeCampaigns(
  data: Record<string, unknown>,
  authored: AuthoredPrice[],
  ctx: PriceContext,
): ResolvedPrice | null {
  if (!ctx.pricingEnabled) return null;

  // 1. A price list beats everything — it is the most specific statement. The
  // buyer's lists are asked in priority order and the first that prices this
  // entry wins (F-470).
  const lists = priceListsOf(ctx);
  for (const listId of lists) {
    const row = pick(authored, ctx.currency.code, listId, ctx.at, ctx.productUnitId);
    if (row) return fromAuthored(row, ctx.currency, "price_list", ctx, listId);
  }

  // 2. The entry's own authored price for the requested currency.
  const own = pick(authored, ctx.currency.code, null, ctx.at, ctx.productUnitId);
  if (own) return fromAuthored(own, ctx.currency, "authored", ctx);

  // 3. The same two in the BASE currency, before the shelf price is converted
  // (F-148): a buyer with a price list who switched currency was shown the
  // retail price, converted, and lost the price their list gives them.
  for (const listId of [...lists, null]) {
    const row = pick(authored, ctx.baseCurrency.code, listId, ctx.at, ctx.productUnitId);
    if (!row) continue;
    const price = convertOrKeep(
      Money.of(row.amountMinor, ctx.baseCurrency),
      row.compareAtMinor,
      ctx,
    );
    // Still the list's price, so a campaign on that list applies to it as it
    // does in the base currency.
    return listId === null ? price : { ...price, priceListId: listId };
  }

  const base = readBasePrice(data);
  if (base.amountMinor === null) return null;

  // 4. The base price, converted when we can and asked to, else as it stands.
  return convertOrKeep(Money.of(base.amountMinor, ctx.baseCurrency), base.compareAtMinor, ctx);
}

function fromAuthored(
  row: AuthoredPrice,
  currency: MoneyCurrency,
  source: PriceSource,
  ctx: PriceContext,
  priceListId?: string,
): ResolvedPrice {
  return {
    amountMinor: row.amountMinor,
    compareAtMinor: row.compareAtMinor,
    currency,
    source,
    ...(priceListId ? { priceListId } : {}),
    onSale: onSaleOf(row.amountMinor, row.compareAtMinor),
    transactionCurrency: currency,
    displayMode: displayModeOf(ctx),
  };
}

/** The buyer group's display preference; gross-first when there is no group. */
const displayModeOf = (ctx: PriceContext): "INCLUSIVE" | "EXCLUSIVE" =>
  ctx.group?.priceDisplayMode ?? "INCLUSIVE";

/**
 * The base amount, converted to the requested currency when a rate exists.
 * Without a rate the base currency is returned unchanged — showing the real
 * price in the wrong currency is honest; inventing a number is not.
 */
function convertOrKeep(
  amount: Money,
  compareAtMinor: number | null,
  ctx: PriceContext,
): ResolvedPrice {
  const sameCurrency = ctx.currency.code === ctx.baseCurrency.code;
  if (sameCurrency || !ctx.rate) {
    return {
      amountMinor: amount.amountMinor,
      compareAtMinor,
      currency: ctx.baseCurrency,
      source: "base",
      onSale: onSaleOf(amount.amountMinor, compareAtMinor),
      transactionCurrency: ctx.baseCurrency,
      displayMode: displayModeOf(ctx),
    };
  }
  const converted = amount.convertTo(ctx.currency, ctx.rate.value);
  const compareAt =
    compareAtMinor === null
      ? null
      : Money.of(compareAtMinor, ctx.baseCurrency).convertTo(ctx.currency, ctx.rate.value)
          .amountMinor;
  return {
    amountMinor: converted.amountMinor,
    compareAtMinor: compareAt,
    currency: ctx.currency,
    source: "converted",
    approximate: true,
    onSale: onSaleOf(converted.amountMinor, compareAt),
    // What the shop would actually charge stays the base currency.
    transactionCurrency: ctx.baseCurrency,
    rateUsedAt: ctx.rate.at,
    displayMode: displayModeOf(ctx),
  };
}

/** Group a flat batch of authored rows by entry, ready for {@link resolvePrice}. */
export function groupAuthoredByEntry<T extends AuthoredPrice & { entryId: string }>(
  rows: T[],
): Map<string, T[]> {
  const byEntry = new Map<string, T[]>();
  for (const row of rows) {
    const list = byEntry.get(row.entryId);
    if (list) list.push(row);
    else byEntry.set(row.entryId, [row]);
  }
  return byEntry;
}
