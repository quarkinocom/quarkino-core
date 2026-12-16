import type { ResolvedPrice } from "./price-resolver.js";
import { loadEntityTranslations } from "../i18n/translation-store.js";
import { getDefaultLocale } from "../i18n/locale-settings.js";
import { mergeRecord } from "../../i18n/translatable.js";
import { campaignTranslatable } from "../commerce/commerce.translatables.js";

/**
 * Prices, with each campaign badge in the reader's language (#1118).
 *
 * A campaign's `badgeLabel` ("-15%", "Black Friday", "Saldi") is the one piece
 * of campaign copy a customer reads, next to every discounted price. The price
 * path carries no locale, and should not: the same resolved price serves a
 * cart, an order desk and a storefront, and only the last shows a badge. So
 * the badge is translated here, at the edge where the reader's language is
 * known, in ONE batched translation read however many campaigns the response
 * shows.
 *
 * Returns new price objects rather than editing them. A resolved price is
 * computed per request today, but a cache added in front of it tomorrow would
 * turn an in-place edit into one reader's language served to the next.
 */
export async function inReaderLanguage(
  prices: ReadonlyMap<string, ResolvedPrice>,
  locale: string,
): Promise<Map<string, ResolvedPrice>> {
  const campaignIds = [
    ...new Set(
      [...prices.values()].flatMap((price) => (price.campaign ? [price.campaign.campaignId] : [])),
    ),
  ];
  if (campaignIds.length === 0) return new Map(prices);

  const [translations, defaultLocale] = await Promise.all([
    loadEntityTranslations("campaign", campaignIds),
    getDefaultLocale(),
  ]);
  const out = new Map<string, ResolvedPrice>();
  for (const [id, price] of prices) {
    const campaign = price.campaign;
    if (!campaign) {
      out.set(id, price);
      continue;
    }
    const { badgeLabel } = mergeRecord(
      { badgeLabel: campaign.badgeLabel },
      translations.get(campaign.campaignId) ?? {},
      campaignTranslatable.fields,
      locale,
      defaultLocale,
    );
    out.set(id, { ...price, campaign: { ...campaign, badgeLabel } });
  }
  return out;
}

/** One price, the same way — for the single-entry reads. */
export async function priceInReaderLanguage(
  price: ResolvedPrice | null,
  locale: string,
): Promise<ResolvedPrice | null> {
  if (!price?.campaign) return price;
  return (await inReaderLanguage(new Map([["price", price]]), locale)).get("price") ?? price;
}
