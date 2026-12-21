import type { ShippingRuleField } from "./types.js";

/**
 * The catalogue key of a rule type's name, and of one of its fields. A rule
 * declares neither: the names follow from the type, so a label cannot be left
 * pointing at another rule's wording (`amountMinor` is "Fee" on a flat rate and
 * "Fee per kilogram" on `per_kg`). A module's rule brings its own entries.
 */
export const ruleTypeLabelKey = (type: string): string => `shipping.rule_type.${type}`;
export const ruleFieldLabelKey = (type: string, path: string): string =>
  `shipping.rule_field.${type}.${path}`;

type FieldSpec = Omit<ShippingRuleField, "labelKey" | "required" | "fields"> & {
  required?: boolean;
  fields?: readonly FieldSpec[];
};

function build(type: string, specs: readonly FieldSpec[], path: string): ShippingRuleField[] {
  return specs.map(({ fields, required, ...rest }) => {
    const at = path ? `${path}.${rest.key}` : rest.key;
    return {
      ...rest,
      labelKey: ruleFieldLabelKey(type, at),
      required: required === true,
      ...(fields ? { fields: build(type, fields, at) } : {}),
    };
  });
}

/** The fields of a rule the core ships, with their labels named by the convention above. */
export function ruleFields(type: string, specs: readonly FieldSpec[]): ShippingRuleField[] {
  return build(type, specs, "");
}
