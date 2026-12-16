import type { SaleFieldDefinition, SaleValue } from "./types.js";

/**
 * Per-field value checking (M29 T29.2) — pure, and the ONLY place a rule value's
 * shape is decided. Returns a catalog **key** (never an English sentence) so the
 * error handler localizes it under `details.fields`, or null when the value is
 * acceptable.
 *
 * Deliberately parameter-free keys: `details.fields` carries one message per
 * field with no per-field params, so "must be within the allowed range" is the
 * honest phrasing — the descriptor already tells the client what the range is.
 */

const DEFAULT_MAX_LENGTH = 500;
const DEFAULT_MAX_ITEMS = 100;

/** Numeric bounds per field type; `percent` defaults to 0…100, money to ≥ 0. */
function boundsOf(field: SaleFieldDefinition): { min?: number; max?: number; integer: boolean } {
  switch (field.type) {
    case "number":
      return { min: field.min, max: field.max, integer: field.integer === true };
    case "percent":
      return { min: field.min ?? 0, max: field.max ?? 100, integer: false };
    case "money":
      return { min: field.min ?? 0, max: field.max, integer: true };
    case "duration_hours":
      return { min: field.min ?? 0, max: field.max, integer: true };
    default:
      return { integer: false };
  }
}

function checkList(
  value: unknown,
  maxItems: number,
  allowed: ReadonlySet<string> | undefined,
): string | null {
  if (!Array.isArray(value)) return "sale_rules.field_invalid_type";
  if (value.length > maxItems) return "sale_rules.field_too_many_items";
  if (value.some((v) => typeof v !== "string" || v.length === 0)) {
    return "sale_rules.field_invalid_type";
  }
  if (new Set(value as string[]).size !== value.length) return "sale_rules.field_duplicate_item";
  if (allowed && (value as string[]).some((v) => !allowed.has(v))) {
    return "sale_rules.field_invalid_option";
  }
  return null;
}

/**
 * Check one value against its field definition.
 *
 * @param allowed the option values this field accepts, when the caller resolved
 *   them (an unresolved dynamic source simply skips the membership check rather
 *   than rejecting everything).
 */
export function checkFieldValue(
  field: SaleFieldDefinition,
  value: unknown,
  allowed?: ReadonlySet<string>,
): string | null {
  // Display-only copy is never writable — submitting it is a client bug.
  if (field.type === "alert") return "sale_rules.field_not_writable";

  if (value === null || value === undefined) {
    return field.required ? "sale_rules.field_required" : null;
  }

  switch (field.type) {
    case "boolean":
      return typeof value === "boolean" ? null : "sale_rules.field_invalid_type";

    case "number":
    case "percent":
    case "money":
    case "duration_hours": {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        return "sale_rules.field_invalid_type";
      }
      const { min, max, integer } = boundsOf(field);
      if (integer && !Number.isSafeInteger(value)) return "sale_rules.field_not_integer";
      if (min !== undefined && value < min) return "sale_rules.field_out_of_range";
      if (max !== undefined && value > max) return "sale_rules.field_out_of_range";
      return null;
    }

    case "text": {
      if (typeof value !== "string") return "sale_rules.field_invalid_type";
      if (field.required && value.trim() === "") return "sale_rules.field_required";
      if (value.length > (field.maxLength ?? DEFAULT_MAX_LENGTH))
        return "sale_rules.field_too_long";
      if (field.pattern && !field.pattern.test(value)) return "sale_rules.field_invalid_format";
      return null;
    }

    case "select": {
      if (typeof value !== "string" || value.length === 0) return "sale_rules.field_invalid_type";
      if (allowed && !allowed.has(value)) return "sale_rules.field_invalid_option";
      return null;
    }

    case "multiselect":
      return checkList(value, field.maxItems ?? DEFAULT_MAX_ITEMS, allowed);

    case "term_ref":
    case "shipping_method_ref":
    case "currency_ref":
    case "tax_class_ref":
    case "form_ref": {
      if (field.multiple) return checkList(value, field.maxItems ?? DEFAULT_MAX_ITEMS, allowed);
      if (typeof value !== "string" || value.length === 0) return "sale_rules.field_invalid_type";
      if (allowed && !allowed.has(value)) return "sale_rules.field_invalid_option";
      return null;
    }
  }
}

/** Whether a stored default is a legal value for its field (a boot-time guard). */
export function isValidDefault(field: SaleFieldDefinition, value: SaleValue): boolean {
  if (field.type === "alert") return value === null || value === undefined;
  return checkFieldValue(field, value) === null;
}
