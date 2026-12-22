import { resolveHiddenFields, validateFieldValue } from "../fields/validate.js";
import { fieldErrors } from "../fields/render.js";
import { LEGACY_CONTROLS, toRegistryKey } from "../fields/legacy.js";
import type { FieldSpec } from "../fields/types.js";
import type { FormFieldType } from "../../generated/prisma/enums.js";
import type { PublicFormFieldDTO } from "../../models/form/form.types.js";

/**
 * The form surface's entry point (M35 T35.1e).
 *
 * An adapter over the field registry, not a validator. What a valid email or a
 * valid date is now lives once, in `src/services/fields/`, and a form applies
 * the same rules content and spec sheets do.
 *
 * Two of this file's old answers were wrong and are gone (`docs/field-registry.md`):
 * a ticked HTML checkbox posts `"on"`, which was read as `false` and recorded a
 * yes as a no with no error (D5); and `Date.parse` accepted `"3/4/2020"`, which
 * is two different days depending on the reader (D9). Both now refuse rather
 * than guess. `CHECKBOX` and `RADIO` were never types — they are a `boolean` and
 * a `select` drawn differently — so they travel as the author's `control`.
 */

export interface CleanedValue {
  key: string;
  label: string;
  type: FormFieldType;
  value: string | number | boolean | string[] | null;
}

export interface ValidationResult {
  cleaned: CleanedValue[];
  errors: Record<string, string>;
}

/** A published form field as a registry spec. */
function toSpec(field: PublicFormFieldDTO): FieldSpec {
  const config: Record<string, unknown> = {};
  if (field.options) config.options = field.options;
  if (field.minLength != null) config.minLength = field.minLength;
  if (field.maxLength != null) config.maxLength = field.maxLength;
  return {
    key: field.key,
    label: field.label,
    type: toRegistryKey(field.type, "form"),
    required: field.required,
    config,
    control: LEGACY_CONTROLS[field.type] ?? null,
    // A form coerces what a browser sends (D1), stores `null` for an unanswered
    // field, and `false` for an unticked box — which is the only reading
    // available when an unticked box and an absent field are the same wire (D4).
    visibleWhen: field.visibleWhen ?? null,
    strictness: "coercing",
    onEmpty: field.type === "CHECKBOX" ? "false" : "null",
  };
}

/**
 * Validates a raw submission payload against a form's field definitions.
 *
 * - Only keys that correspond to a real field are considered; anything extra
 *   the client sent is ignored (never persisted).
 * - Returns a per-field `errors` map (empty means valid) plus a `cleaned`
 *   snapshot — an ordered list of { key, label, type, value } that becomes the
 *   immutable record stored on the submission, so it stays readable even if
 *   the form is edited later.
 */
export function validateSubmission(
  fields: PublicFormFieldDTO[],
  rawValues: Record<string, unknown>,
  /** The language the refusals are worded in (F-623); the fallback locale when absent. */
  locale?: string,
): ValidationResult {
  const errors: Record<string, string> = {};
  const cleaned: CleanedValue[] = [];

  const specs = fields.map(toSpec);
  // Once, before any answer is validated (T58.2). A hidden question is not
  // asked: its `required` does not apply, and an answer submitted for it is
  // refused rather than snapshotted into a submission nobody can explain.
  const hidden = resolveHiddenFields(specs, rawValues);

  for (const [index, field] of fields.entries()) {
    const spec = specs[index] ?? toSpec(field);
    const outcome = validateFieldValue(spec, rawValues[field.key], { hidden });
    if (!outcome.ok) {
      Object.assign(errors, fieldErrors(field.key, outcome, locale));
      continue;
    }
    if ("omit" in outcome) continue;
    cleaned.push({
      key: field.key,
      label: field.label,
      // The stored snapshot keeps the ENUM the form was built with, not the
      // registry key: it is a record of what the author published, and rewriting
      // it would edit submissions that have already been read and replied to.
      type: field.type,
      value: outcome.value as CleanedValue["value"],
    });
  }

  return { cleaned, errors };
}
