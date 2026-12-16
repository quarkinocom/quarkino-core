import { defineSalePanel } from "../commerce/sale-rules/define.js";

/**
 * The `مراحل پردازش سفارش` (fulfillment) sale panel (M29 T29.16) — which order
 * workflow this shop runs, and the time limits around it.
 *
 * The lifecycle itself is data (T29.13's `OrderState`/`OrderTransition` rows and
 * the code-owned effect registry); this panel only chooses which workflow a new
 * order enters and the two windows a shop actually tunes: how long a placed
 * order may wait to be finalised, and after how long an unpaid one is
 * auto-cancelled. `0` on either means "no limit".
 */
export const fulfillmentSalePanel = defineSalePanel({
  key: "fulfillment",
  titleKey: "sale_rules.fulfillment.title",
  descriptionKey: "sale_rules.fulfillment.description",
  group: "fulfillment",
  sortOrder: 2,
  // Order processing is a cart-to-order concern; with the cart off there is
  // nothing to fulfil, so the panel disappears with it.
  featureKey: "cart",
  requiredCapability: "orders:manage",
  fields: [
    {
      key: "fulfillment_workflow",
      type: "select",
      optionsSource: "orderWorkflows",
      labelKey: "sale_rules.fulfillment.workflow",
      hintKey: "sale_rules.fulfillment.workflow_hint",
    },
    {
      key: "fulfillment_finalize_limit_hours",
      type: "duration_hours",
      labelKey: "sale_rules.fulfillment.finalize_limit_hours",
      hintKey: "sale_rules.fulfillment.finalize_limit_hours_hint",
      // Up to a year; 0 = no limit.
      min: 0,
      max: 8760,
    },
    {
      key: "fulfillment_auto_cancel_hours",
      type: "duration_hours",
      labelKey: "sale_rules.fulfillment.auto_cancel_hours",
      hintKey: "sale_rules.fulfillment.auto_cancel_hours_hint",
      min: 0,
      max: 8760,
    },
  ],
  defaults: {
    // Unset ⇒ the instance's default (only) workflow.
    fulfillment_workflow: null,
    fulfillment_finalize_limit_hours: 0,
    fulfillment_auto_cancel_hours: 0,
  },
});
