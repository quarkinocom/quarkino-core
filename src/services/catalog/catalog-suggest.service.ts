import {
  suggestEntriesByTitle,
  type SuggestedEntry,
} from "../../repositories/catalog/product-query.repository.js";
import { GUEST_GATE } from "../../modules/content/public/readers.js";
import { suggestedProductCards } from "./catalog-read.service.js";
import { countSearched } from "./product-query.service.js";
import { getDefaultLocale } from "../i18n/locale-settings.js";
import type { ProductCard } from "./catalog-view.js";

export interface CatalogSuggestions {
  collections: SuggestedEntry[];
  brands: SuggestedEntry[];
  products: ProductCard[];
  /** How many products the list finds for the same words: "all N results". */
  total: number;
}

/**
 * What to offer while a person types into the shop's search box: the
 * collections and brands whose name holds the query, and the newest products
 * whose title does.
 *
 * Titles only. A word deep in a product's text makes a poor suggestion, and
 * folding one short title per candidate is what keeps a keystroke cheap; the
 * grid's `search`, over the title, reference and tagline, is the full answer
 * the box leads to. The comparison folds as that `search` does
 * (`text_search_normalise` on both sides), so "كيف" finds "کیف".
 *
 * `total` is the grid's: how many products its `search` finds for the words, so
 * it may be more than the titles that hold them. It costs one count, about
 * 2 ms where 5 000 products match, off the text stored since #297.
 *
 * The products are the grid's cards, read through the grid's own query, so a
 * suggestion is gated, priced and narrowed to the shop exactly as the card the
 * person lands on, and a short query carries the same bound
 * (`content.filter_surface_too_large` on a catalogue past it). The order is the
 * grid's default, newest first.
 */
export async function suggestCatalog(
  query: string,
  limit: number,
  baseUrl: string,
  currency: string | null,
  userId: string | null,
  storefront: string | null,
  locale: string,
): Promise<CatalogSuggestions> {
  // Products first: their bound refuses a short query on a catalogue too large
  // for it before the collections and brands are read.
  const products = await suggestedProductCards(
    query,
    limit,
    baseUrl,
    currency,
    userId,
    storefront,
    locale,
  );
  const shown = await getDefaultLocale();
  const guest = GUEST_GATE.sql("entries");
  const [collections, brands, total] = await Promise.all([
    suggestEntriesByTitle("collection", query, limit, storefront, guest, shown),
    suggestEntriesByTitle("brand", query, limit, storefront, guest, shown),
    countSearched(query, userId, storefront),
  ]);
  return { collections, brands, products, total };
}
