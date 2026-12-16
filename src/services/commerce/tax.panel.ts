import { defineSalePanel } from "./sale-rules/define.js";

/**
 * The `قوانین مالیاتی` panel — how a shop type relates to tax.
 *
 * The percentages are NOT here: they live in effective-dated rates (T29.6) so
 * they can differ per destination and change on a date. What a shop decides is
 * the *policy*: whether its prices already include tax, which class its products
 * default to, how shipping is treated, where the place of supply is read from,
 * how rounding is done, and which categories are exempt.
 *
 * `tax_behavior` is the one switch that changes what a stored price MEANS, which
 * is why it is a first-class rule rather than a global setting.
 */
export const taxSalePanel = defineSalePanel({
  key: "tax",
  titleKey: "sale_rules.tax.title",
  descriptionKey: "sale_rules.tax.description",
  group: "money",
  sortOrder: 2,
  requiredCapability: "settings:manage",
  fields: [
    {
      key: "tax_behavior",
      type: "select",
      labelKey: "sale_rules.tax.behavior",
      hintKey: "sale_rules.tax.behavior_hint",
      options: [
        { value: "NONE", labelKey: "sale_rules.tax.behavior_none" },
        { value: "INCLUSIVE", labelKey: "sale_rules.tax.behavior_inclusive" },
        { value: "EXCLUSIVE", labelKey: "sale_rules.tax.behavior_exclusive" },
      ],
    },
    {
      key: "tax_class",
      type: "tax_class_ref",
      labelKey: "sale_rules.tax.default_class",
      hintKey: "sale_rules.tax.default_class_hint",
      dependsOn: { field: "tax_behavior", equals: "INCLUSIVE" },
    },
    {
      key: "tax_address_basis",
      type: "select",
      labelKey: "sale_rules.tax.address_basis",
      hintKey: "sale_rules.tax.address_basis_hint",
      options: [
        { value: "destination", labelKey: "sale_rules.tax.basis_destination" },
        { value: "origin", labelKey: "sale_rules.tax.basis_origin" },
        { value: "billing", labelKey: "sale_rules.tax.basis_billing" },
        { value: "shipping", labelKey: "sale_rules.tax.basis_shipping" },
      ],
    },
    {
      key: "tax_origin_country",
      type: "text",
      labelKey: "sale_rules.tax.origin_country",
      hintKey: "sale_rules.tax.origin_country_hint",
      maxLength: 2,
      // Empty is a meaningful value here: "we have not said where we sell from".
      pattern: /^([A-Za-z]{2})?$/,
    },
    {
      key: "tax_digital_evidence",
      type: "select",
      labelKey: "sale_rules.tax.digital_evidence",
      hintKey: "sale_rules.tax.digital_evidence_hint",
      options: [
        { value: "require_two_matching", labelKey: "sale_rules.tax.evidence_two_matching" },
        { value: "prefer_billing", labelKey: "sale_rules.tax.evidence_prefer_billing" },
      ],
    },
    {
      // The request header an edge sets to the visitor's country (#1324): the
      // second item of evidence for a download or a service. Empty where no
      // edge sets one, and then nothing is read: a header nobody overwrites is
      // the client's own claim.
      key: "tax_ip_country_header",
      type: "text",
      labelKey: "sale_rules.tax.ip_country_header",
      hintKey: "sale_rules.tax.ip_country_header_hint",
      maxLength: 64,
      pattern: /^([A-Za-z][A-Za-z0-9-]*)?$/,
    },
    {
      key: "tax_reverse_charge",
      type: "boolean",
      labelKey: "sale_rules.tax.reverse_charge",
      hintKey: "sale_rules.tax.reverse_charge_hint",
    },
    {
      key: "tax_export_zero_rated",
      type: "boolean",
      labelKey: "sale_rules.tax.export_zero_rated",
      hintKey: "sale_rules.tax.export_zero_rated_hint",
    },
    {
      key: "tax_micro_business_origin",
      type: "boolean",
      labelKey: "sale_rules.tax.micro_business",
      hintKey: "sale_rules.tax.micro_business_hint",
    },
    {
      key: "tax_zero_rated_keeps_gross",
      type: "boolean",
      labelKey: "sale_rules.tax.zero_rated_keeps_gross",
      hintKey: "sale_rules.tax.zero_rated_keeps_gross_hint",
      dependsOn: { field: "tax_behavior", equals: "INCLUSIVE" },
    },
    {
      key: "tax_shipping_basis",
      type: "select",
      labelKey: "sale_rules.tax.shipping_basis",
      hintKey: "sale_rules.tax.shipping_basis_hint",
      options: [
        { value: "proportional", labelKey: "sale_rules.tax.shipping_proportional" },
        { value: "highest_rate", labelKey: "sale_rules.tax.shipping_highest" },
        { value: "own_class", labelKey: "sale_rules.tax.shipping_own_class" },
        { value: "none", labelKey: "sale_rules.tax.shipping_none" },
      ],
    },
    {
      key: "tax_rounding",
      type: "select",
      labelKey: "sale_rules.tax.rounding",
      hintKey: "sale_rules.tax.rounding_hint",
      options: [
        { value: "per_line", labelKey: "sale_rules.tax.rounding_per_line" },
        { value: "per_order", labelKey: "sale_rules.tax.rounding_per_order" },
      ],
    },
    {
      key: "tax_discount_treatment",
      type: "select",
      labelKey: "sale_rules.tax.discount_treatment",
      hintKey: "sale_rules.tax.discount_treatment_hint",
      options: [
        { value: "before_tax", labelKey: "sale_rules.tax.discount_before" },
        { value: "after_tax", labelKey: "sale_rules.tax.discount_after" },
      ],
    },
    {
      key: "tax_exempt_terms",
      type: "term_ref",
      labelKey: "sale_rules.tax.exempt_terms",
      hintKey: "sale_rules.tax.exempt_terms_hint",
      multiple: true,
      maxItems: 50,
    },
  ],
  defaults: {
    // The default behaviour, as data: prices already include the tax.
    tax_behavior: "INCLUSIVE",
    tax_class: null,
    tax_address_basis: "destination",
    // Empty on purpose: an instance that has not declared where it sells FROM
    // treats every sale as domestic, which is exactly the pre-M29 behaviour.
    // Nothing is zero-rated until the seller says where it is established.
    tax_origin_country: "",
    tax_digital_evidence: "require_two_matching",
    tax_ip_country_header: "",
    tax_reverse_charge: true,
    tax_export_zero_rated: true,
    tax_micro_business_origin: false,
    tax_zero_rated_keeps_gross: false,
    tax_shipping_basis: "proportional",
    tax_rounding: "per_line",
    tax_discount_treatment: "before_tax",
    tax_exempt_terms: [],
  },
  /** With tax switched off, the rest of the panel describes nothing. */
  normalize: (values) =>
    values.tax_behavior === "NONE"
      ? { ...values, tax_class: null, tax_exempt_terms: [] }
      : { ...values },
});
