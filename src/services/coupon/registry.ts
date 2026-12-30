import { isDeepStrictEqual } from "node:util";
import { composedMap } from "../../modules/composed.js";
import type { FieldWords, MessageTerms, PhraseTerm } from "../../utils/app-error.js";
import { settingTerm, unknownSettingTerm } from "../commerce/rule-words.js";
import type { CouponRule, CouponRuleHandler } from "./types.js";
import { defineCouponRule } from "./rules/define.js";
import { couponEffects } from "./rules/effects.js";
import { couponGates } from "./rules/gates.js";
import { validateAgainstSpec, type CouponRuleProblem } from "./rules/spec.js";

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

/** What is wrong with a rule list, and where: `path` is inside the list (`[1].config.maxTotal`). */
export interface CouponRulesProblem {
  path: string;
  key: string;
  params: Record<string, string | number>;
  /** The whole refusal as an English sentence, naming the index and the type: for a log. */
  message: string;
  /** What the refusal calls the rule and its settings, for the reader (#362). */
  words: NonNullable<FieldWords[string]>;
  /** Whether it is about one rule's settings, so the sentence above the fields has to say which rule. */
  inConfig?: true;
}

/** The labels of one setting problem, by the names `describeCouponRuleTypes` gives a form. */
function settingWords(type: string, problem: CouponRuleProblem): MessageTerms {
  const { field, known, options } = problem.params ?? {};
  const at = problem.field ?? "";
  const labels = `coupon.rule_setting.${type}`;
  const several = (value: string | number) => String(value).split(", ");
  const unknown = known !== undefined || problem.key === "coupon.rule_takes_no_settings";
  // A key of a row is known by its row's labels.
  const parent = at.includes("].") ? `${at.slice(0, at.lastIndexOf("["))}.` : "";
  return {
    ...(field !== undefined
      ? { field: unknown ? unknownSettingTerm(`${field}`) : settingTerm(labels, `${field}`) }
      : {}),
    ...(known !== undefined
      ? { known: several(known).map((name) => settingTerm(labels, `${parent}${name}`)) }
      : {}),
    ...(options !== undefined
      ? {
          options: several(options).map(
            (option) => `coupon.rule_option.${type}.${field}.${option}`,
          ),
        }
      : {}),
  };
}

/**
 * Validates a coupon's rule list against the registry: every type must be known
 * and its config must pass the handler's own `validate`. Returns the first
 * problem, or null when valid. Used by the admin write path (T5.6).
 *
 * `stored` is what the coupon (or the published version) already holds (#144). A
 * rule identical to one of those is not a new write, so the handler's own
 * `validate` is not asked again: a type may stop being creatable
 * (GIFT_WITH_PURCHASE, F-137) and a coupon that carries one must still save the
 * rest of its rules. The declaration's shape check still runs on it. An edited
 * rule is a new one and is refused as before.
 */
export function findCouponRulesProblem(
  rules: unknown,
  stored: readonly unknown[] = [],
): CouponRulesProblem | null {
  if (!Array.isArray(rules)) {
    return {
      path: "",
      key: "coupon.rules_not_a_list",
      params: {},
      message: "rules must be an array.",
      words: {},
    };
  }
  for (let i = 0; i < rules.length; i++) {
    const place = { place: i + 1 };
    const rule = rules[i] as Partial<CouponRule> | null;
    if (!rule || typeof rule !== "object" || typeof rule.type !== "string") {
      return {
        path: `[${i}]`,
        key: "coupon.rule_malformed",
        params: { index: i },
        message: `rules[${i}] must be an object with a string type.`,
        words: { params: place },
      };
    }
    const { type } = rule;
    const at = { index: i, type };
    const handler = REGISTRY.get(type);
    if (!handler) {
      return {
        path: `[${i}].type`,
        key: "coupon.rule_type_unknown",
        params: at,
        message: `rules[${i}]: unknown rule type "${type}".`,
        words: { params: place },
      };
    }
    const typeTerm = { type: handler.labelKey ?? `coupon.rule_type.${type}` };
    const config = rule.config ?? {};
    if (typeof config !== "object" || Array.isArray(config)) {
      return {
        path: `[${i}].config`,
        key: "coupon.rule_config_malformed",
        params: at,
        message: `rules[${i}].config must be an object.`,
        words: { params: place, terms: typeTerm },
      };
    }
    const inConfig = (problem: CouponRuleProblem): CouponRulesProblem => ({
      path: problem.field ? `[${i}].config.${problem.field}` : `[${i}].config`,
      key: problem.key,
      params: { ...problem.params, ...at },
      message: `rules[${i}] (${type}): ${problem.message}`,
      words: { params: place, terms: { ...typeTerm, ...settingWords(type, problem) } },
      inConfig: true,
    });
    // The declaration first, then the handler's cross-key checks (#828). In
    // this order because `validate` may assume every key it reads is present
    // and of the declared type — which is what lets a handler's own check be
    // about the RULE rather than about JSON.
    const shape = validateAgainstSpec(handler.config, config);
    if (shape) return inConfig(shape);
    if (stored.some((held) => isDeepStrictEqual(held, rule))) continue;
    const problem = handler.validate?.(config);
    if (!problem) continue;
    return inConfig(
      typeof problem === "string"
        ? { key: "coupon.rule_config_invalid", params: { reason: problem }, message: problem }
        : problem,
    );
  }
  return null;
}

/** The same answer as one English sentence: what a refusal's `message` says. */
export function validateCouponRules(
  rules: unknown,
  stored: readonly unknown[] = [],
): string | null {
  return findCouponRulesProblem(rules, stored)?.message ?? null;
}

/** The same answer as one sentence of the catalogue, for the reader: which rule, then what is wrong. */
export function couponRulesSentence(problem: CouponRulesProblem): PhraseTerm {
  const { params, terms } = problem.words;
  const said = {
    key: problem.key,
    params: { ...problem.params, ...params },
    ...(terms ? { terms } : {}),
  };
  if (!problem.inConfig) return said;
  return {
    key: "coupon.rule_at",
    ...(params ? { params } : {}),
    terms: { type: terms!.type!, problem: said },
  };
}

/**
 * The refusal's `details`: the problem at its place in the body, by key, for the
 * error handler to write in the reader's language (#222).
 */
export function couponRulesDetails(
  body: "rules" | "draftRules",
  problem: CouponRulesProblem,
): Record<string, unknown> {
  const field = `${body}${problem.path}`;
  return { fields: { [field]: problem.key }, fieldParams: { [field]: problem.params } };
}

/** The labels those `details` are told in, by the same field. */
export const couponRulesWords = (
  body: "rules" | "draftRules",
  problem: CouponRulesProblem,
): FieldWords => ({ [`${body}${problem.path}`]: problem.words });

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
