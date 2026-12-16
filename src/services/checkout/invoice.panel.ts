import { defineSalePanel } from "../commerce/sale-rules/define.js";

/**
 * The `فاکتور` (invoice) sale panel (M29 T29.16) — whether the shop issues an
 * invoice, the prefix its numbers wear, and a free-text legal note that rides on
 * every one (the place a shop states its reverse-charge or export wording).
 *
 * The seller's own legal identity (name, VAT id, address) stays a global setting
 * read by `getLegalEntity()` — it belongs to the instance, not to one shop type —
 * so this panel is the per-type layer on top of it.
 */
export const invoiceSalePanel = defineSalePanel({
  key: "invoice",
  titleKey: "sale_rules.invoice.title",
  descriptionKey: "sale_rules.invoice.description",
  group: "checkout",
  sortOrder: 3,
  featureKey: "cart",
  requiredCapability: "settings:manage",
  fields: [
    {
      key: "invoice_enabled",
      type: "boolean",
      labelKey: "sale_rules.invoice.enabled",
      hintKey: "sale_rules.invoice.enabled_hint",
    },
    {
      key: "invoice_number_prefix",
      type: "text",
      labelKey: "sale_rules.invoice.number_prefix",
      hintKey: "sale_rules.invoice.number_prefix_hint",
      maxLength: 12,
      pattern: /^[A-Z0-9-]*$/,
    },
    {
      key: "invoice_legal_note",
      type: "text",
      labelKey: "sale_rules.invoice.legal_note",
      hintKey: "sale_rules.invoice.legal_note_hint",
      maxLength: 1000,
    },
  ],
  defaults: {
    invoice_enabled: true,
    invoice_number_prefix: "INV",
    invoice_legal_note: "",
  },
});
