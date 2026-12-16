import type { FieldSpec, FieldValueResult } from "../types.js";
import { sourcedOptions } from "../option-sources.js";

/**
 * The two things a validator can say, as functions (M35 T35.1c).
 *
 * Object literals returned inline widen badly — a union of `{ params: { min } }`
 * and `{ params: { max } }` infers an optional `undefined` on both, which no
 * longer satisfies `Record<string, string | number>`. Naming the return type
 * once here keeps nineteen validators from repeating the annotation.
 */
export function accept(value: unknown): FieldValueResult {
  return { ok: true, value };
}

export function reject(
  messageKey: string,
  params?: Record<string, string | number>,
): FieldValueResult {
  return params ? { ok: false, messageKey, params } : { ok: false, messageKey };
}

/** A definition's own config, as a plain bag. */
export function configOf(spec: FieldSpec): Record<string, unknown> {
  return spec.config ?? {};
}

/** A finite number from config, or undefined. */
export function numberOption(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * The options a choice type offers, as values.
 *
 * One shape — `{ value, label? }[]` — because specs stored a bare `string[]`
 * and everyone else stored objects (`docs/field-registry.md` D7). The migration
 * rewrites the spec shape; this reads only the unified one, so a stray legacy
 * array is a definition that was not migrated rather than a silently accepted
 * second format.
 */
export function optionValues(spec: FieldSpec): Set<string> {
  // A field that names a source offers the source's options and none of its
  // own (#1303): none at all while the source's unit is off.
  const raw = sourcedOptions(configOf(spec)) ?? configOf(spec).options;
  if (!Array.isArray(raw)) return new Set();
  const out = new Set<string>();
  for (const option of raw) {
    if (
      option &&
      typeof option === "object" &&
      typeof (option as { value?: unknown }).value === "string"
    ) {
      out.add((option as { value: string }).value);
    }
  }
  return out;
}
