import { CAPABILITIES } from "../authz/capabilities.js";
import type { FeatureDefinition } from "./types.js";

/** Feature keys are a single snake_case token, e.g. "cases", "two_factor". */
const KEY_PATTERN = /^[a-z][a-z0-9_]*$/;

/**
 * Validates and freezes a single feature definition. Throwing here means a
 * developer mistake (bad key, unknown capability, a core feature that defaults
 * off) surfaces at module load — never at request time when the surface is being
 * gated.
 */
export function defineFeature(def: FeatureDefinition): FeatureDefinition {
  if (!KEY_PATTERN.test(def.key)) {
    throw new Error(`Feature key must be snake_case: "${def.key}"`);
  }
  if (!def.label.trim()) throw new Error(`Feature "${def.key}" needs a label.`);
  if (!def.description.trim()) throw new Error(`Feature "${def.key}" needs a description.`);
  if (!def.group.trim()) throw new Error(`Feature "${def.key}" needs a group.`);
  if (def.capability != null && !CAPABILITIES.includes(def.capability)) {
    throw new Error(`Feature "${def.key}" references an unknown capability: "${def.capability}"`);
  }
  // A core feature is structural — it must default on (it can never be disabled).
  if (def.core && !def.defaultEnabled) {
    throw new Error(`Core feature "${def.key}" must default enabled.`);
  }
  return Object.freeze(def);
}
