import {
  suggestCollections,
  type SuggestedCollection,
} from "../../repositories/catalog/product-query.repository.js";
import { firstProductCards } from "./catalog-read.service.js";
import type { ProductCard } from "./catalog-view.js";

export interface CatalogSuggestions {
  collections: SuggestedCollection[];
  products: ProductCard[];
}

/**
 * What to offer while a person types into the shop's search box: the
 * collections whose name holds the query, and the first products the grid's own
 * `search` finds for it.
 *
 * The products ARE the grid's, read through `listProductCards`, so a
 * suggestion is gated, priced and narrowed to the shop exactly as the card the
 * person lands on, and a short query carries the same bound
 * (`content.filter_surface_too_large` on a catalogue past it). The order is the
 * grid's default, newest first: a suggestion box with its own ranking would
 * disagree with the page the person is sent to.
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
  // for it before the collections are read.
  // The grid's read without its count: five cards need no total.
  const products = await firstProductCards(
    { search: query, pageSize: limit },
    baseUrl,
    currency,
    userId,
    storefront,
    locale,
  );
  const collections = await suggestCollections(query.trim(), limit, storefront);
  return { collections, products };
}
