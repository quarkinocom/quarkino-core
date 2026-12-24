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
    labelKey: "commerce_feature.catalog.label",
    description: "Public product, collection and brand browsing with facets.",
    descriptionKey: "commerce_feature.catalog.description",
    group: "commerce",
    defaultEnabled: true,
    capability: "content:manage",
    public: true,
  }),
  defineFeature({
    key: "cart",
    label: "Shopping cart",
    labelKey: "commerce_feature.cart.label",
    description: "Guest + user carts, reservations and gifting.",
    descriptionKey: "commerce_feature.cart.description",
    group: "commerce",
    defaultEnabled: true,
    dependsOn: ["catalog"],
    capability: null,
    public: true,
  }),
  defineFeature({
    key: "shipping",
    label: "Shipping",
    labelKey: "commerce_feature.shipping.label",
    description: "Shipping zones, methods and rate offers.",
    descriptionKey: "commerce_feature.shipping.description",
    group: "commerce",
    defaultEnabled: true,
    capability: "shipping:manage",
    public: true,
  }),
  defineFeature({
    key: "checkout",
    label: "Checkout & orders",
    labelKey: "commerce_feature.checkout.label",
    description: "Stripe checkout, order lifecycle, tracking and customer order views.",
    descriptionKey: "commerce_feature.checkout.description",
    group: "commerce",
    defaultEnabled: true,
    dependsOn: ["cart", "shipping"],
    capability: "orders:manage",
    public: true,
  }),
  defineFeature({
    key: "coupons",
    label: "Coupons & discounts",
    labelKey: "commerce_feature.coupons.label",
    description: "Coupon engine (gates + effects) applied to the cart.",
    descriptionKey: "commerce_feature.coupons.description",
    group: "commerce",
    defaultEnabled: true,
    dependsOn: ["cart"],
    capability: "coupons:manage",
  }),
];
