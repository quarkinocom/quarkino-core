import { defineFeature } from "./define.js";
import type { FeatureDefinition } from "./types.js";

/**
 * Commerce module features. A shop turns these on; a content-only instance
 * leaves them off. The dependency graph is a DAG:
 * checkout needs a cart + shipping; a cart needs a catalog; coupons need a cart.
 */
export const commerceFeatures: FeatureDefinition[] = [
  defineFeature({
    key: "catalog",
    label: "Product catalog",
    description: "Public product, collection and brand browsing with facets.",
    group: "commerce",
    defaultEnabled: true,
    capability: "content:manage",
    public: true,
  }),
  defineFeature({
    key: "cart",
    label: "Shopping cart",
    description: "Guest + user carts, reservations and gifting.",
    group: "commerce",
    defaultEnabled: true,
    dependsOn: ["catalog"],
    capability: null,
    public: true,
  }),
  defineFeature({
    key: "shipping",
    label: "Shipping",
    description: "Shipping zones, methods and rate offers.",
    group: "commerce",
    defaultEnabled: true,
    capability: "shipping:manage",
    public: true,
  }),
  defineFeature({
    key: "checkout",
    label: "Checkout & orders",
    description: "Stripe checkout, order lifecycle, tracking and customer order views.",
    group: "commerce",
    defaultEnabled: true,
    dependsOn: ["cart", "shipping"],
    capability: "orders:manage",
    public: true,
  }),
  defineFeature({
    key: "coupons",
    label: "Coupons & discounts",
    description: "Coupon engine (gates + effects) applied to the cart.",
    group: "commerce",
    defaultEnabled: true,
    dependsOn: ["cart"],
    capability: "coupons:manage",
  }),
];
