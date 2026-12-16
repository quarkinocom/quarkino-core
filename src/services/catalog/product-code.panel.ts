import { defineSalePanel } from "../commerce/sale-rules/define.js";

/**
 * The `کدهای کالا` (product code) sale panel (M29 T29.16) — whether the shop
 * mints a SKU-style code for a new piece automatically, and the prefix it wears.
 *
 * The generated value lands on the entry's unique `reference` (the same column
 * the `entries_product_reference_unique` index has guarded since M6), so an
 * auto-generated code is subject to exactly the same one-per-shop guarantee an
 * operator-typed one is. The prefix is only meaningful once auto-generation is
 * on, which is a `dependsOn` rather than a comment: the descriptor disables it
 * AND the write path rejects it, so the two can never disagree.
 */
export const productCodeSalePanel = defineSalePanel({
  key: "product_code",
  titleKey: "sale_rules.product_code.title",
  descriptionKey: "sale_rules.product_code.description",
  group: "general",
  sortOrder: 2,
  requiredCapability: "settings:manage",
  fields: [
    {
      key: "product_code_auto_generate",
      type: "boolean",
      labelKey: "sale_rules.product_code.auto_generate",
      hintKey: "sale_rules.product_code.auto_generate_hint",
    },
    {
      key: "product_code_prefix",
      type: "text",
      labelKey: "sale_rules.product_code.prefix",
      hintKey: "sale_rules.product_code.prefix_hint",
      // Short enough to stay a prefix; a code that is mostly prefix is a name.
      maxLength: 12,
      // Uppercase letters, digits, hyphen — the alphabet a code is safe to wear
      // in a URL and an invoice line without escaping.
      pattern: /^[A-Z0-9-]*$/,
      dependsOn: { field: "product_code_auto_generate", equals: true },
    },
  ],
  defaults: {
    // Off by default: silently minting a code for a shop that types its own
    // would collide with a house scheme it already runs (owner's Quark grief).
    product_code_auto_generate: false,
    product_code_prefix: "",
  },
});
