import { isDeepStrictEqual } from "node:util";
import { composedMap } from "../../modules/composed.js";
import type { CouponRule, CouponRuleHandler } from "./types.js";
import { defineCouponRule } from "./rules/define.js";
import { couponEffects } from "./rules/effects.js";
import { couponGates } from "./rules/gates.js";
import { validateAgainstSpec } from "./rules/spec.js";

/**
 * The rule registry. The engine only ever looks rules up by type, so a
 * brand-new rule type is a new handler and the engine core is never touched.
 *
 * Since M72 T72.4 the set is what the composition holds: commerce contributes
 * the gates and effects the core ships, and a module may contribute a rule
 * type. Where nothing was composed, every rule the core ships answers.
 */
function buildRegistry(
  handlers: readonly CouponRuleHandler[],
): ReadonlyMap<string, CouponRuleHandler> {
  const map = new Map<string, CouponRuleHandler>();
  for (const handler of handlers) {
    defineCouponRule(handler);
    if (map.has(handler.type))
      throw new Error(`Two coupon rules claim the type "${handler.type}".`);
    map.set(handler.type, handler);
  }
  return map;
}

const REGISTRY = composedMap(
  "couponRules",
  () => [...couponGates, ...couponEffects],
  buildRegistry,
);

export function getRule(type: string): CouponRuleHandler | undefined {
  return REGISTRY.get(type);
}

export function isKnownRule(type: string): boolean {
  return REGISTRY.has(type);
}

/**
 * Every registered type, for the rule that checks the registry against itself
 * (#828). Sorted, so a failure names the same type every time.
 */
export function listRuleTypes(): string[] {
  return [...REGISTRY.keys()].sort();
}

/**
 * Validates a coupon's rule list against the registry: every type must be known
 * and its config must pass the handler's own `validate`. Returns a field-scoped
 * error message, or null when valid. Used by the admin write path (T5.6).
 *
 * `stored` is what the coupon (or the published version) already holds (#144). A
 * rule identical to one of those is not a new write, so the handler's own
 * `validate` is not asked again: a type may stop being creatable
 * (GIFT_WITH_PURCHASE, F-137) and a coupon that carries one must still save the
 * rest of its rules. The declaration's shape check still runs on it. An edited
 * rule is a new one and is refused as before.
 */
export function validateCouponRules(
  rules: unknown,
  stored: readonly unknown[] = [],
): string | null {
  if (!Array.isArray(rules)) return "rules must be an array.";
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i] as Partial<CouponRule> | null;
    if (!rule || typeof rule !== "object" || typeof rule.type !== "string") {
      return `rules[${i}] must be an object with a string type.`;
    }
    const handler = REGISTRY.get(rule.type);
    if (!handler) return `rules[${i}]: unknown rule type "${rule.type}".`;
    const config = rule.config ?? {};
    if (typeof config !== "object" || Array.isArray(config)) {
      return `rules[${i}].config must be an object.`;
    }
    // The declaration first, then the handler's cross-key checks (#828). In
    // this order because `validate` may assume every key it reads is present
    // and of the declared type — which is what lets a handler's own check be
    // about the RULE rather than about JSON.
    const shape = validateAgainstSpec(handler.config, config);
    if (shape) return `rules[${i}] (${rule.type}): ${shape}`;
    if (stored.some((held) => isDeepStrictEqual(held, rule))) continue;
    const error = handler.validate?.(config);
    if (error) return `rules[${i}] (${rule.type}): ${error}`;
  }
  return null;
}

/**
 * Test seam: a rule type every composition answers with as well, so a test can
 * prove the engine runs a type it has never heard of. Pair with
 * `removeTestCouponRule`.
 */
export function addTestCouponRule(handler: CouponRuleHandler): void {
  REGISTRY.addForTests([handler], (entry) => entry.type);
}

export function removeTestCouponRule(type: string): void {
  REGISTRY.removeForTests([type]);
}
