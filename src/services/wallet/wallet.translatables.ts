import { prisma } from "../../database/prisma.js";
import { defineTranslatable } from "../i18n/translatable-define.js";

/**
 * The wallet's translatable types (M81 T81.9): the name and the description a
 * buyer reads on the list of top-up products. `listTopUpProducts` reads them,
 * in the language the request asked for.
 *
 * Guarded by `settings:manage`, the capability that carries the products' own
 * permissions (`wallet_top_up_products.*`), so translating a name never widens
 * who can touch a product.
 */
export const walletTopUpProductTranslatable = defineTranslatable({
  type: "walletTopUpProduct",
  fields: [{ field: "title", maxLength: 200 }, { field: "description" }],
  surface: {
    kind: "fields",
    capability: "settings:manage",
    loadOne: (id) => prisma.walletTopUpProduct.findUnique({ where: { id } }),
    loadAll: () => prisma.walletTopUpProduct.findMany(),
    idOf: (row) => String(row.id),
  },
});

export const WALLET_TRANSLATABLES = [walletTopUpProductTranslatable];
