import { composedMap } from "../../../modules/composed.js";
import type { FieldWords } from "../../../utils/app-error.js";
import { settingTerm, unknownSettingTerm } from "../../commerce/rule-words.js";
import { defineShippingRule } from "./define.js";
import { ruleTypeLabelKey } from "./fields.js";
import { shippingGates } from "./gates.js";
import { shippingRates } from "./rates.js";
import type {
  ShippingRule,
  ShippingRuleField,
  ShippingRuleHandler,
  ShippingRuleProblem,
} from "./types.js";

/**
 * The shipping rule registry (M29 T29.21) — the coupon registry's twin. The
 * engine only looks rules up by type, so a new rule type is a new handler.
 *
 * Since M72 T72.4 the set is what the composition holds: commerce contributes
 * the gates and rates the core ships, and a module may contribute a rule type.
 * Where nothing was composed, every rule the core ships answers.
 */
function buildRegistry(
  handlers: readonly ShippingRuleHandler[],
): ReadonlyMap<string, ShippingRuleHandler> {
  const map = new Map<string, ShippingRuleHandler>();
  for (const handler of handlers) {
    defineShippingRule(handler);
    if (map.has(handler.type)) {
      throw new Error(`Two shipping rules claim the type "${handler.type}".`);
    }
    map.set(handler.type, handler);
  }
  return map;
}

const REGISTRY = composedMap(
  "shippingRules",
  () => [...shippingGates, ...shippingRates],
  buildRegistry,
);

export function getRule(type: string): ShippingRuleHandler | undefined {
  return REGISTRY.get(type);
}

/**
 * The shape of a rule's config against the fields it declares (F-497): a key the rule does not read
 * is refused (it was stored and ignored, so an operator believed it did something), and an integer is
 * a whole number, zero or more (a fraction or a negative amount
 * passed `validate` and was priced as written).
 */
function checkFields(
  fields: readonly ShippingRuleField[],
  config: Record<string, unknown>,
  index: number,
  type: string,
  path = "",
): ShippingRuleProblem | null {
  const known = new Map(fields.map((field) => [field.key, field]));
  for (const [key, value] of Object.entries(config)) {
    const field = known.get(key);
    const name = path ? `${path}.${key}` : key;
    if (!field) return { key: "shipping.rule_field_unknown", params: { index, type, field: name } };
    if (field.type === "integer" && value !== undefined && value !== null) {
      // A rule that wants more than zero (a divisor) says so itself, in `validate`.
      if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
        return { key: "shipping.rule_field_not_whole", params: { index, type, field: name } };
      }
    }
    if (field.type === "list" && field.fields && Array.isArray(value)) {
      for (const [position, item] of value.entries()) {
        if (typeof item !== "object" || item === null || Array.isArray(item)) {
          return { key: "shipping.rule_config_malformed", params: { index, type } };
        }
        const inner = checkFields(
          field.fields,
          item as Record<string, unknown>,
          index,
          type,
          `${name}[${position}]`,
        );
        if (inner) return inner;
      }
    }
  }
  return null;
}

/**
 * Validate a method's rule list against the registry: every type must be known
 * and its config must pass the handler's own `validate`. Returns the first problem
 * as a message key with its values (naming the index and the type — AC9), or null
 * when valid.
 */
export function validateShippingRules(rules: unknown): ShippingRuleProblem | null {
  if (!Array.isArray(rules)) return { key: "shipping.rules_not_a_list" };
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i] as Partial<ShippingRule> | null;
    if (!rule || typeof rule !== "object" || typeof rule.type !== "string") {
      return { key: "shipping.rule_malformed", params: { index: i } };
    }
    const handler = REGISTRY.get(rule.type);
    if (!handler) {
      return { key: "shipping.rule_type_unknown", params: { index: i, type: rule.type } };
    }
    const config = rule.config ?? {};
    if (typeof config !== "object" || Array.isArray(config)) {
      return { key: "shipping.rule_config_malformed", params: { index: i, type: rule.type } };
    }
    const shaped = handler.fields ? checkFields(handler.fields, config, i, rule.type) : null;
    if (shaped) return shaped;
    const problem = handler.validate?.(config);
    if (!problem) continue;
    const at = { index: i, type: rule.type };
    return typeof problem === "string"
      ? { key: "shipping.rule_config_invalid", params: { ...at, reason: problem } }
      : { key: problem.key, params: { ...problem.params, ...at } };
  }
  return null;
}

/** What a refusal calls the rule and its settings: the rule's place counted from one, and labels (#362). */
export function shippingRuleWords(problem: ShippingRuleProblem): FieldWords[string] {
  const { index, type, field, first, second } = problem.params ?? {};
  // A type nobody declares has no name: the refusal says it as it was sent.
  const known = typeof type === "string" && REGISTRY.get(type) !== undefined;
  const setting = (path: string | number) => settingTerm(`shipping.rule_field.${type}`, `${path}`);
  return {
    params: typeof index === "number" ? { place: index + 1 } : {},
    terms: {
      ...(known ? { type: ruleTypeLabelKey(type) } : {}),
      ...(field !== undefined
        ? {
            field:
              problem.key === "shipping.rule_field_unknown"
                ? unknownSettingTerm(`${field}`)
                : setting(field),
          }
        : {}),
      ...(first !== undefined ? { first: setting(first) } : {}),
      ...(second !== undefined ? { second: setting(second) } : {}),
    },
  };
}

/**
 * Test seam: a rule type every composition answers with as well. Pair with
 * `removeTestShippingRule`.
 */
export function addTestShippingRule(handler: ShippingRuleHandler): void {
  REGISTRY.addForTests([handler], (entry) => entry.type);
}

export function removeTestShippingRule(type: string): void {
  REGISTRY.removeForTests([type]);
}

/** Every rule type here, sorted: what the contract test holds to the manifests. */
export function listShippingRuleTypes(): string[] {
  return [...REGISTRY.keys()].sort();
}

/** Every rule, in the order the registry holds them: the core's gates and rates, then a module's. */
export function listShippingRuleHandlers(): ShippingRuleHandler[] {
  return [...REGISTRY.values()];
}
