import { defineSalePanel } from "../commerce/sale-rules/define.js";

/**
 * The `مربوط به مشتری` (customer) sale panel (M29 T29.16) — who may check out
 * and what they must tell the shop first.
 *
 * `checkout_guest_enabled` keeps its exact key so the legacy global setting is
 * still its fallback (D29.6) and `getCheckoutConfig()` reads it unchanged — this
 * panel simply gives the knob a per-shop home. `customer_required_fields` are
 * enforced at checkout server-side (missing ones come back in `details.fields`),
 * and the default group decides which price list an unsegmented buyer sees.
 */
export const CUSTOMER_REQUIRABLE_FIELDS = ["first_name", "last_name", "company", "phone"] as const;

export const customerSalePanel = defineSalePanel({
  key: "customer",
  titleKey: "sale_rules.customer.title",
  descriptionKey: "sale_rules.customer.description",
  group: "checkout",
  sortOrder: 2,
  featureKey: "cart",
  requiredCapability: "settings:manage",
  fields: [
    {
      key: "checkout_guest_enabled",
      type: "boolean",
      labelKey: "sale_rules.customer.allow_guest_checkout",
      hintKey: "sale_rules.customer.allow_guest_checkout_hint",
    },
    {
      key: "customer_required_fields",
      type: "multiselect",
      labelKey: "sale_rules.customer.required_fields",
      hintKey: "sale_rules.customer.required_fields_hint",
      options: [
        { value: "first_name", labelKey: "sale_rules.customer.field_first_name" },
        { value: "last_name", labelKey: "sale_rules.customer.field_last_name" },
        { value: "company", labelKey: "sale_rules.customer.field_company" },
        { value: "phone", labelKey: "sale_rules.customer.field_phone" },
      ],
    },
    {
      key: "customer_default_group",
      type: "select",
      optionsSource: "customerGroups",
      labelKey: "sale_rules.customer.default_group",
      hintKey: "sale_rules.customer.default_group_hint",
    },
  ],
  defaults: {
    // Off by default (M6 decision): a high-value purchase wants a known buyer.
    checkout_guest_enabled: false,
    customer_required_fields: [],
    customer_default_group: null,
  },
});
