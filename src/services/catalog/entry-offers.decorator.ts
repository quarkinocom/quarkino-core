import { ENTRY_OFFERS_READ, type EntryOffer } from "../../modules/content/public/entry-points.js";
import { defineDecorator } from "../decoration/define.js";
import { productCardsByIds } from "./catalog-read.service.js";
import { PRODUCT_TYPE_KEY } from "./product-type-key.js";

/**
 * The products on a curated list say what they are sold at, as their cards do:
 * read by the grid's own reader, once for the page, for this reader's group. A
 * page with no product asks nothing. The list has narrowed to its organisation.
 */
export const offersOnCuratedLists = defineDecorator(ENTRY_OFFERS_READ, {
  key: "commerce.product-offers",
  order: 100,
  decorate: (inner) => async (query) => {
    const offers = new Map(await inner(query));
    const ids = query.entries
      .filter((entry) => entry.typeKey === PRODUCT_TYPE_KEY && !offers.has(entry.id))
      .map((entry) => entry.id);
    const cards = await productCardsByIds(ids, "", null, query.userId, null, query.locale);
    for (const { id, price, priceFrom, pricesVary, availability } of cards) {
      const offer: EntryOffer = { price, priceFrom, pricesVary, availability };
      offers.set(id, offer);
    }
    return offers;
  },
});
