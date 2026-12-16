import { ValidationError } from "../../utils/app-error.js";
import { assertEnabledLocale } from "./locale-settings.js";
import { writeEntityTranslation, removeEntityTranslation } from "./translation-store.js";
import type { TranslatableField } from "../../i18n/translatable.js";
import { translatableField } from "./translatable-registry.js";

/**
 * The validated write-side of the mapping-i18n store (M28 T28.2). Every
 * translation write goes through here so the registry allow-list, locale
 * enablement, and value shape are all enforced before a row is persisted — a
 * request can never write an arbitrary `(entityType, field)` pair or a
 * disabled locale. The allow-list is the composed `translatables`
 * (`translatable-registry.ts`, M76 T76.2): a type whose unit is off is not on
 * it. Reads use the pure helpers in `src/i18n/translatable.ts` plus the
 * store's batched loader directly.
 */

export interface WriteTranslationInput {
  entityType: string;
  entityId: string;
  field: string;
  locale: string;
  /** A `text` value, or a value→label map for a `json-labels` field. */
  value: string | Record<string, string>;
}

/** The registered spec for a field, or a keyed 422 if it isn't translatable. */
function requireTranslatableField(entityType: string, field: string): TranslatableField {
  const spec = translatableField(entityType, field);
  if (!spec) {
    throw new ValidationError(
      { field: "translation.field_not_translatable" },
      { messageKey: "translation.field_not_translatable", params: { entityType, field } },
    );
  }
  return spec;
}

/**
 * Validate a value against its field spec and return the string to store:
 * `text` is length-checked and stored as-is; `json-labels` must be a plain
 * value→label map and is JSON-serialized (source-option parity is layered on by
 * the spec/settings services, T28.7/T28.8).
 */
export function validateTranslationValue(
  spec: TranslatableField,
  value: string | Record<string, string>,
): string {
  if ((spec.kind ?? "text") === "json-labels") {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw new ValidationError(
        { value: "translation.invalid_labels" },
        { messageKey: "translation.invalid_labels" },
      );
    }
    for (const label of Object.values(value)) {
      if (typeof label !== "string") {
        throw new ValidationError(
          { value: "translation.invalid_labels" },
          { messageKey: "translation.invalid_labels" },
        );
      }
    }
    return JSON.stringify(value);
  }

  if (typeof value !== "string") {
    throw new ValidationError(
      { value: "translation.invalid_value" },
      { messageKey: "translation.invalid_value" },
    );
  }
  if (spec.maxLength !== undefined && value.length > spec.maxLength) {
    throw new ValidationError(
      { value: "translation.value_too_long" },
      { messageKey: "translation.value_too_long", params: { max: spec.maxLength } },
    );
  }
  return value;
}

/** Validate + persist one localized value (registry + locale + shape enforced). */
export async function writeTranslation(input: WriteTranslationInput): Promise<void> {
  const spec = requireTranslatableField(input.entityType, input.field);
  await assertEnabledLocale(input.locale, "locale");
  const value = validateTranslationValue(spec, input.value);
  await writeEntityTranslation({
    entityType: input.entityType,
    entityId: input.entityId,
    field: input.field,
    locale: input.locale,
    value,
  });
}

/** Remove one localized value (registry-checked); a no-op if already absent. */
export async function clearTranslation(
  entityType: string,
  entityId: string,
  field: string,
  locale: string,
): Promise<void> {
  requireTranslatableField(entityType, field);
  await removeEntityTranslation(entityType, entityId, field, locale);
}
