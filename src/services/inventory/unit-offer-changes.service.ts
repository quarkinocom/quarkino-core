import { prisma } from "../../database/prisma.js";
import { UNIT_AVAILABILITY_CHANGED } from "../../modules/commerce/public/events.js";
import {
  findProductsWithOfferChanges,
  findPublishedPagesOf,
  takeUnitOfferChanges,
  type UnitOfferChange,
} from "../../repositories/catalog/unit-offer-change.repository.js";
import { emit } from "../events/emit.js";

/** Products told in one transaction: writers of their units wait for it, so it is short. */
export const OFFER_CHANGE_BATCH = 50;

/**
 * Tells `commerce.unit.availabilityChanged` for every unit whose offer is not
 * what a visitor was last told (#295, D-016). Returns how many events it stated.
 *
 * What moved is compared, not that something moved: a hold placed and released
 * between two runs offers what it offered, and is dropped in silence. One event
 * for each published page of a product, naming all of its units that changed.
 * A product nobody can read has no page to rebuild, and `content.entry.published`
 * tells of it when it has one.
 *
 * The changes are taken and the events stated in one transaction, so a run that
 * fails leaves both undone. It stops at the first pass that takes nothing: a
 * unit somebody is writing is skipped, and the next run finds it.
 */
export async function stateUnitOfferChanges(batch = OFFER_CHANGE_BATCH): Promise<number> {
  let stated = 0;
  for (;;) {
    const products = await findProductsWithOfferChanges(batch);
    if (products.length === 0) return stated;
    const pass = await prisma.$transaction(async (tx) => {
      const taken = await takeUnitOfferChanges(tx, products);
      const moved = new Map<string, UnitOfferChange[]>();
      for (const change of taken) {
        if (change.before === change.now) continue;
        const units = moved.get(change.translationGroupId) ?? [];
        units.push(change);
        moved.set(change.translationGroupId, units);
      }
      const pages = moved.size > 0 ? await findPublishedPagesOf(tx, [...moved.keys()]) : [];
      for (const page of pages) {
        await emit(tx, UNIT_AVAILABILITY_CHANGED, {
          entryId: page.id,
          organizationId: page.organizationId,
          typeKey: page.contentType.key,
          slug: page.slug,
          entryLocale: page.locale,
          units: moved.get(page.translationGroupId)!.map(({ productUnitId, now }) => ({
            productUnitId,
            availability: (now ?? "retired") as "in_stock" | "reserved" | "sold" | "retired",
          })),
        });
      }
      return { taken: taken.length, stated: pages.length };
    });
    stated += pass.stated;
    if (pass.taken === 0) return stated;
  }
}
