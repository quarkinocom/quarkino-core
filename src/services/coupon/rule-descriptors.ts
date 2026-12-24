import { getRule, listRuleTypes } from "./registry.js";
import type { ConfigSpec, KeySpec } from "./rules/spec.js";

/**
 * The coupon rule types, described for a form that builds a rule as a row (#144).
 *
 * Read from the same registry and the same `config` declarations the admin
 * write path validates a rule against, so the descriptor cannot drift from
 * what is accepted: a setting that is required here is refused when missing
 * there, and the bounds are the same numbers.
 *
 * The shape follows `configFields` of the notification providers (#135):
 * `name`, `labelKey`, `type`, `kind`, `required`, `min`, `max`, `options`, with
 * `unit` and `refersTo` added for what a coupon's settings measure and name.
 */

/** How a form draws a setting: the one word a client switches on. */
export type RuleSettingKind = "number" | "text" | "select" | "list" | "rows";

export interface CouponRuleSettingDescription {
  name: string;
  labelKey: string;
  type: "number" | "string" | "string[]" | "object[]";
  kind: RuleSettingKind;
  required: boolean;
  min?: number;
  max?: number;
  /** The values a text setting may take, when it is a choice. */
  options?: string[];
  /** `minor`, `percent`, `count` or `datetime`: what the value is measured in. */
  unit?: NonNullable<KeySpec["unit"]>;
  /**
   * `order` on an amount in minor units: it is read in the order's currency,
   * the currency the cart is priced in, and not a currency of its own.
   */
  currency?: "order";
  /** What an id (or a list of them) identifies, so a picker can be offered. */
  refersTo?: NonNullable<KeySpec["refersTo"]>;
  /** For `rows`: the settings of one row. */
  fields?: CouponRuleSettingDescription[];
  /** For `rows`: settings of which each row holds at least one (#172). */
  atLeastOneOf?: string[];
}

export interface CouponRuleTypeDescription {
  type: string;
  /** A gate decides whether the code applies; an effect decides what it takes off. */
  kind: "gate" | "effect";
  labelKey: string;
  descriptionKey: string;
  /** Kept for rules already stored; a new one is refused. */
  legacy: boolean;
  /** Settings of which the rule needs at least one; none of them is `required` alone (#172). */
  atLeastOneOf: string[];
  /** Pairs of settings of which the second must be later than the first, when both are given. */
  increasing: [string, string][];
  settings: CouponRuleSettingDescription[];
}

function kindOf(spec: KeySpec): RuleSettingKind {
  if (spec.kind === "int") return "number";
  if (spec.kind === "stringArray") return "list";
  if (spec.kind === "objectArray") return "rows";
  return spec.values ? "select" : "text";
}

function describeSettings(prefix: string, spec: ConfigSpec): CouponRuleSettingDescription[] {
  return Object.entries(spec).map(([name, key]) => {
    const labelKey = `${prefix}.${name}`;
    return {
      name,
      labelKey,
      type:
        key.kind === "int"
          ? "number"
          : key.kind === "stringArray"
            ? "string[]"
            : key.kind === "objectArray"
              ? "object[]"
              : "string",
      kind: kindOf(key),
      required: key.required === true,
      ...(key.min !== undefined ? { min: key.min } : {}),
      ...(key.max !== undefined ? { max: key.max } : {}),
      ...(key.values ? { options: [...key.values] } : {}),
      ...(key.unit ? { unit: key.unit } : {}),
      ...(key.unit === "minor" ? { currency: "order" as const } : {}),
      ...(key.refersTo ? { refersTo: key.refersTo } : {}),
      ...(key.items ? { fields: describeSettings(labelKey, key.items) } : {}),
      ...(key.itemsAtLeastOneOf ? { atLeastOneOf: [...key.itemsAtLeastOneOf] } : {}),
    };
  });
}

/**
 * Every registered rule type, sorted by type. The catalogue keys are derived:
 * `coupon.rule_type.<TYPE>` and `.description`, and
 * `coupon.rule_setting.<TYPE>.<name>` (a row's settings go one level deeper).
 * A rule a module contributes ships its own, under those names or the ones its
 * handler declares.
 */
export function describeCouponRuleTypes(): CouponRuleTypeDescription[] {
  return listRuleTypes().map((type) => {
    const handler = getRule(type)!;
    return {
      type,
      kind: handler.kind,
      labelKey: handler.labelKey ?? `coupon.rule_type.${type}`,
      descriptionKey: handler.descriptionKey ?? `coupon.rule_type.${type}.description`,
      legacy: handler.legacy === true,
      atLeastOneOf: [...(handler.atLeastOneOf ?? [])],
      increasing: (handler.increasing ?? []).map(([first, second]) => [first, second]),
      settings: describeSettings(`coupon.rule_setting.${type}`, handler.config),
    };
  });
}
