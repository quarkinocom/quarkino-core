import { composedMap } from "../../../modules/composed.js";
import { defineShippingRule } from "./define.js";
import { shippingGates } from "./gates.js";
import { shippingRates } from "./rates.js";
import type { ShippingRule, ShippingRuleHandler, ShippingRuleProblem } from "./types.js";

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
    const problem = handler.validate?.(config);
    if (!problem) continue;
    const at = { index: i, type: rule.type };
    return typeof problem === "string"
      ? { key: "shipping.rule_config_invalid", params: { ...at, reason: problem } }
      : { key: problem.key, params: { ...problem.params, ...at } };
  }
  return null;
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
