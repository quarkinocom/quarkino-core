import { defineReferenceData } from "../../data/reference/define.js";
import { tableStore } from "../../data/reference/stores.js";

/**
 * The built-in `manual` carrier (M71 T71.4), so a shop can dispatch by hand and
 * record its own tracking codes
 * from its first day, with no third-party integration (T29.23).
 *
 * The zones, methods and rates are not here: where a shop ships, and for how
 * much, is the shop's, so they are the `shop` recipe's (T71.9).
 */
export const shippingCarriers = defineReferenceData({
  key: "shipping.carriers",
  owner: "commerce",
  description: "The manual carrier: dispatch by hand, tracking codes typed in.",
  since: "1.0.0",
  // The provider is what the code dispatches through.
  converge: ["providerKey"],
  default: ["name", "enabled", "sortOrder"],
  rows: () => [
    {
      key: "manual",
      fields: { providerKey: "manual", name: "Manual dispatch", enabled: true, sortOrder: 0 },
    },
  ],
  store: tableStore({
    table: (tx) => tx.shippingCarrier,
    keyColumn: "key",
    fields: ["providerKey", "name", "enabled", "sortOrder"],
  }),
});
