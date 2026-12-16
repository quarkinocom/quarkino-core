import { composedMap } from "../../../modules/composed.js";
import { defineShippingRule } from "./define.js";
import { shippingGates } from "./gates.js";
import { shippingRates } from "./rates.js";
import type { ShippingRule, ShippingRuleHandler } from "./types.js";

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
 * and its config must pass the handler's own `validate`. Returns a field-scoped
 * error message (naming the index and the type — AC9), or null when valid.
 */
export function validateShippingRules(rules: unknown): string | null {
  if (!Array.isArray(rules)) return "rules must be an array.";
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i] as Partial<ShippingRule> | null;
    if (!rule || typeof rule !== "object" || typeof rule.type !== "string") {
      return `rules[${i}] must be an object with a string type.`;
    }
    const handler = REGISTRY.get(rule.type);
    if (!handler) return `rules[${i}]: unknown rule type "${rule.type}".`;
    const config = rule.config ?? {};
    if (typeof config !== "object" || Array.isArray(config)) {
      return `rules[${i}].config must be an object.`;
    }
    const error = handler.validate?.(config);
    if (error) return `rules[${i}] (${rule.type}): ${error}`;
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
