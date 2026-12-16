import { validateFieldValue } from "../fields/validate.js";
import { fieldErrors } from "../fields/render.js";
import { toRegistryKey } from "../fields/legacy.js";
import type { FieldSpec } from "../fields/types.js";
import type { ResolvedSpecKey } from "../../models/spec/spec.types.js";

/**
 * The spec-sheet surface's entry point (M35 T35.1e).
 *
 * An adapter over the field registry. Two things about spec keys were genuinely
 * different and both survive as DECLARED properties of the definition rather
 * than as branches inside the engine (`docs/field-registry.md` D1, D4): a spec
 * key reads its input **strictly**, so a numeric string is not a number here
 * even though it is everywhere else; and an unprovided optional value **omits
 * the key** rather than writing `null`. Both decide what is already stored.
 *
 * Performs NO I/O — membership of a keyId in the form is enforced by the caller
 * (T15.4); keys absent from `keys` are ignored here.
 */

export interface SpecValidationResult {
  /** Coerced values keyed by keyId — only present for keys that validated. */
  values: Record<string, unknown>;
  /** keyId → message. Empty means valid. */
  errors: Record<string, string>;
}

/** A resolved spec key as a registry spec. */
function toSpec(key: ResolvedSpecKey): FieldSpec {
  return {
    key: key.id,
    label: key.label,
    type: toRegistryKey(key.type, "spec"),
    required: Boolean(key.config.required),
    config: {
      ...key.config,
      // Spec keys stored bare strings where every other surface stored
      // `{ value, label? }` (D7). One shape reaches the engine.
      options: key.options.map((value) => ({ value })),
    },
    strictness: "strict",
    onEmpty: "omit",
  };
}

export function validateSpecValues(
  keys: ResolvedSpecKey[],
  input: Record<string, unknown>,
): SpecValidationResult {
  const values: Record<string, unknown> = {};
  const errors: Record<string, string> = {};

  for (const key of keys) {
    const outcome = validateFieldValue(toSpec(key), input[key.id]);
    if (!outcome.ok) {
      // Prefixed with the label because this map is keyed by the key's ID — a
      // uuid — so the message is the only place a reader learns which spec
      // failed. The old inline sentences carried it the same way.
      for (const [path, message] of Object.entries(fieldErrors(key.id, outcome))) {
        errors[path] = `${key.label}: ${message}`;
      }
      continue;
    }
    if (!("omit" in outcome)) values[key.id] = outcome.value;
  }

  return { values, errors };
}
