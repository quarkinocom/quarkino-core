/**
 * How many variants a product may have on sale at once (D79.7), raised by a
 * later decision and not by configuration. Enforced where a variant is created
 * (`createVariantWithin`, one creation at a time per product), and it is what
 * bounds a product card's `variants[]` in a paged list (`productCardSchema`).
 */
export const MAX_LIVE_VARIANTS = 100;
