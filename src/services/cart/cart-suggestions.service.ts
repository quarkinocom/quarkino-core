import type { CartWithLines } from "../../repositories/cart/cart.repository.js";
import {
  findSavedTogether,
  findSharingReferences,
} from "../../repositories/cart/cart-suggestions.repository.js";
import { productCardsByIds } from "../catalog/catalog-read.service.js";
import type { ProductCard } from "../catalog/catalog-view.js";
import { CART_SUGGESTIONS_MAX } from "../../models/cart/cart.schemas.js";

/** Reference edges read for the second source, whatever the basket holds. */
const SHARED_EDGES_READ = 500;

/**
 * What to suggest beside this basket, as product cards.
 *
 * Two sources, in this order. First, products saved together with the
 * basket's, by the precomputed pairs (strongest support first; every pair is
 * above the privacy floor). Then products that share the basket's collections
 * and brands, most shared first, which answers on a shop with no behaviour
 * yet. Ties go by id, so the same basket answers the same row.
 *
 * 🔒 Scoped to the basket's organisation, twice: the candidates are read in it,
 * and the cards come from the product list's read narrowed to it. Nothing in
 * the basket or saved for later is suggested back. A card is the grid's card
 * for this reader: a product they may not see, or not priced for them, is
 * absent, and a piece already sold is left out. An empty basket, or one with
 * nothing related, answers an empty list rather than "popular": a silent
 * substitute would make the feature's coverage unmeasurable.
 */
export async function suggestionsForCart(
  cart: CartWithLines,
  options: { limit: number; baseUrl: string; currency: string | null; locale: string },
): Promise<ProductCard[]> {
  const held = [
    ...new Set([...cart.lines, ...(cart.savedLines ?? [])].map((line) => line.productEntryId)),
  ];
  if (held.length === 0) return [];
  const limit = Math.min(Math.max(options.limit, 1), CART_SUGGESTIONS_MAX);
  // Twice the row, so a few the reader may not see or that are sold still
  // leave a full one.
  const want = limit * 2;

  const order: string[] = [];
  const seen = new Set<string>();
  const take = (id: string) => {
    if (seen.has(id) || order.length >= want) return;
    seen.add(id);
    order.push(id);
  };

  // A product paired with several of the basket's is as strong as its best pair.
  for (const pair of await findSavedTogether(held, cart.organizationId, want * held.length)) {
    take(pair.relatedId);
  }
  if (order.length < want) {
    const shared = new Map<string, number>();
    for (const edge of await findSharingReferences(held, cart.organizationId, SHARED_EDGES_READ)) {
      shared.set(edge.fromEntryId, (shared.get(edge.fromEntryId) ?? 0) + 1);
    }
    const ranked = [...shared.entries()].sort(
      ([a, countA], [b, countB]) => countB - countA || (a < b ? -1 : a > b ? 1 : 0),
    );
    for (const [id] of ranked) take(id);
  }

  const cards = await productCardsByIds(
    order,
    options.baseUrl,
    options.currency,
    cart.userId,
    cart.organizationId,
    options.locale,
  );
  return cards.filter((card) => card.availability !== "sold").slice(0, limit);
}
