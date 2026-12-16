import { defineSalePanel } from "../commerce/sale-rules/define.js";

/**
 * The `کنترل موجودی` (inventory) sale panel (M29 T29.16) — whether this shop
 * tracks availability at all, and whether each piece is one-of-one.
 *
 * A one-of-one piece is unique, so the default is a single item whose availability
 * moves in_stock → reserved → sold and can never be re-sold. A shop that stocks
 * repeatable goods turns the transitions off, and the reservation state machine
 * (the availability half of the cart) stops holding pieces — the toggle has a
 * server effect, it is not merely a label (see `reservation.service`).
 */
export const inventorySalePanel = defineSalePanel({
  key: "inventory",
  titleKey: "sale_rules.inventory.title",
  descriptionKey: "sale_rules.inventory.description",
  group: "general",
  sortOrder: 3,
  requiredCapability: "settings:manage",
  fields: [
    {
      key: "inventory_transitions_enabled",
      type: "boolean",
      labelKey: "sale_rules.inventory.transitions_enabled",
      hintKey: "sale_rules.inventory.transitions_enabled_hint",
    },
    {
      key: "inventory_one_of_one",
      type: "boolean",
      labelKey: "sale_rules.inventory.one_of_one",
      hintKey: "sale_rules.inventory.one_of_one_hint",
    },
  ],
  defaults: {
    // The one-of-one default: availability is tracked and every piece is unique.
    inventory_transitions_enabled: true,
    inventory_one_of_one: true,
  },
});
