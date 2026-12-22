/**
 * What a coupon rule's config may contain, declared per rule type (#828).
 *
 * ## The failure this exists for
 *
 * A mistyped gate does not fail — it **silently removes the restriction**. The
 * readers in `config.ts` return `null` for a wrong-typed value and every gate
 * treats `null` as *not configured*, so `USAGE_LIMIT {"maxTotal": "5"}` — which
 * is what an HTML form produces without coercion — is an **unlimited** coupon,
 * and `SCOPE {"includeProducts": "p1"}` is 10% off the whole cart. Both are
 * accepted with a 201 and behave as though the restriction had never been
 * written.
 *
 * ## Why a declaration rather than twenty hand-written validators
 *
 * Ten of the twenty-two registered types declared no `validate` at all — the
 * issue counted seven of twenty, which is the other reason to declare rather
 * than hand-write: a list of what needs fixing goes stale and a required field
 * does not. Of the twelve that did validate, `USAGE_LIMIT` checked the one key
 * that decides nothing and ignored the two that do. Hand-written validators
 * drift from the readers beside them precisely because nothing relates the two.
 *
 * 🔴 **The unknown-key rule is the half a per-key type check would miss.**
 * `{"maxTotall": 5}` passes every type check ever written for `maxTotal`,
 * because the key it names is not the key anybody checks. A declaration is an
 * allow-list, so a typo is a 400 with the offending key in it.
 *
 * Cross-key rules — an inverted window, a tier list, "name at least one of
 * these" — stay in each handler's own `validate`, which runs after this.
 */

export type ConfigKind = "int" | "string" | "stringArray" | "objectArray";

export interface KeySpec {
  kind: ConfigKind;
  /** Absent is a refusal rather than a default. */
  required?: boolean;
  /** For `string`: the only values accepted. */
  values?: readonly string[];
  /** For `int`, inclusive. */
  min?: number;
  max?: number;
  /**
   * What the value is measured in, for a form (#144), and for it alone: nothing
   * here changes what is checked.
   *
   * `minor` is an amount in the ORDER's currency, in its minor units (the cart
   * says which currency, and a refusal quoting one is written in it, F-635);
   * `percent` is 0 to 100; `count` is a number of pieces, uses or orders;
   * `datetime` is an ISO 8601 instant.
   */
  unit?: "minor" | "percent" | "count" | "datetime";
  /**
   * For a `string` or `stringArray` of ids: what they identify, so a form can
   * offer a picker. `product`, `collection` and `brand` are ENTRY ids of the
   * content types keyed the same; `user` is a user id; `division` a division
   * id; `country` an ISO 3166-1 alpha-2 code; `currency` an ISO 4217 code;
   * `customer_group` a group key.
   */
  refersTo?:
    | "product"
    | "collection"
    | "brand"
    | "user"
    | "division"
    | "country"
    | "currency"
    | "customer_group";
  /** For an `objectArray`: the keys of one row. Described to a form; checked by the rule's `validate`. */
  items?: ConfigSpec;
}

export type ConfigSpec = Record<string, KeySpec>;

function describe(key: string, spec: KeySpec): string {
  if (spec.values) return `${key} must be one of: ${spec.values.join(", ")}.`;
  switch (spec.kind) {
    case "int":
      if (spec.min !== undefined && spec.max !== undefined) {
        return `${key} must be a whole number between ${spec.min} and ${spec.max}.`;
      }
      if (spec.min !== undefined) return `${key} must be a whole number of at least ${spec.min}.`;
      return `${key} must be a whole number.`;
    case "string":
      return `${key} must be a non-empty string.`;
    case "stringArray":
      return `${key} must be a non-empty array of strings.`;
    case "objectArray":
      return `${key} must be a non-empty array of objects.`;
  }
}

function valueOk(value: unknown, spec: KeySpec): boolean {
  switch (spec.kind) {
    case "int": {
      if (typeof value !== "number" || !Number.isInteger(value)) return false;
      if (spec.min !== undefined && value < spec.min) return false;
      if (spec.max !== undefined && value > spec.max) return false;
      return true;
    }
    case "string": {
      if (typeof value !== "string" || value.length === 0) return false;
      return spec.values ? spec.values.includes(value) : true;
    }
    case "stringArray":
      return (
        Array.isArray(value) && value.length > 0 && value.every((one) => typeof one === "string")
      );
    case "objectArray":
      return (
        Array.isArray(value) &&
        value.length > 0 &&
        value.every((one) => Boolean(one) && typeof one === "object" && !Array.isArray(one))
      );
  }
}

/**
 * Check one rule's config against its declaration. Returns the first problem in
 * a sentence naming the key, or null.
 *
 * Key order is the declaration's, not the payload's, so the same broken config
 * gets the same message every time — a message that moved with the JSON key
 * order would make a failing scenario flaky for a reason nobody would find.
 */
export function validateAgainstSpec(
  spec: ConfigSpec,
  config: Record<string, unknown>,
): string | null {
  for (const key of Object.keys(config)) {
    if (!(key in spec)) {
      const known = Object.keys(spec);
      return known.length === 0
        ? `unknown key "${key}": this rule takes no configuration.`
        : `unknown key "${key}". This rule takes: ${known.join(", ")}.`;
    }
  }
  for (const [key, keySpec] of Object.entries(spec)) {
    const value = config[key];
    if (value === undefined) {
      if (keySpec.required) return `${key} is required.`;
      continue;
    }
    // An explicit `null` is a value, and it is the wrong one. Treating it as
    // "absent" is how the readers behaved and is the whole defect.
    if (!valueOk(value, keySpec)) return describe(key, keySpec);
  }
  return null;
}
