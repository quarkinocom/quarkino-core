import { defineReferenceData } from "../../data/reference/define.js";
import { tableStore } from "../../data/reference/stores.js";
import { seedLocale, seedText } from "../../data/reference/seed-text.js";

/**
 * Commerce's pricing reference data (M71 T71.4): the `default` customer group,
 * the only one shipped: no exemption, prices shown gross, so nothing about
 * pricing changes until an owner decides it should (M29 T29.10).
 *
 * The base currency, which shipped beside it, is the kernel's since M76 T76.2
 * (`services/currency/reference-data.ts`).
 */

const SINCE = "1.0.0";

export const customerGroups = defineReferenceData({
  key: "commerce.customer-groups",
  owner: "commerce",
  description: "The `default` customer group: gross prices, no exemption.",
  since: SINCE,
  // Even `isDefault` is the operator's: making another group the default
  // demotes this one, and a sync that promoted it back would leave two.
  converge: [],
  default: ["isDefault", "name", "taxExempt", "priceDisplayMode", "sortOrder"],
  rows: async (context, tx) => [
    {
      key: "default",
      fields: {
        isDefault: true,
        // In the instance's language (#221).
        name: seedText("customer_group.seed.default.name", await seedLocale(context, tx), "Retail"),
        taxExempt: false,
        priceDisplayMode: "INCLUSIVE",
        sortOrder: 0,
      },
    },
  ],
  store: tableStore({
    table: (tx) => tx.customerGroup,
    keyColumn: "key",
    fields: ["isDefault", "name", "taxExempt", "priceDisplayMode", "sortOrder"],
  }),
});
