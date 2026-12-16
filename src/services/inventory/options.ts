import { validateFieldValue } from "../fields/validate.js";
import { fieldErrors, fieldMessage } from "../fields/render.js";
import { ValidationError } from "../../utils/app-error.js";
import type { ResolvedContentField } from "../../models/content/field.types.js";

/**
 * What distinguishes one unit of a product from another (M38 T38.1c).
 *
 * ## Options are content fields, not a second field system
 *
 * A size list is a `select` field on the product type whose config says
 * `variantOption: true`. That is the entire mechanism, and it is deliberate:
 * the M35 registry already owns validation, admin rendering, translation and
 * the type vocabulary, so a bespoke `product_option` / `product_option_value`
 * pair would be a second field system only the catalog could read — the exact
 * duplication M35 existed to remove. `test/unit/inventory-schema.test.ts`
 * asserts no such table exists.
 *
 * A unit's `optionValues` is then `{ [fieldKey]: value }` over exactly the
 * declared axes — every one of them, and nothing else. Both halves matter: a
 * unit missing an axis is ambiguous (which size IS it?), and a unit carrying a
 * key nobody declared is a value no admin screen will ever show again.
 */

/** The axes a product's units vary along, in the type's own field order. */
export function optionFieldsOf(
  fields: readonly ResolvedContentField[],
): readonly ResolvedContentField[] {
  return fields.filter((field) => field.config?.variantOption === true);
}

/** A unit's option values, as stored. */
export type OptionValues = Readonly<Record<string, unknown>>;

/**
 * Validates a unit's option values against the type's declared axes, returning
 * the normalised values to store.
 *
 * Every declared axis must be present and valid, and nothing else may be. The
 * per-value check is `validateFieldValue` — the same call the content editor
 * makes — so a size outside the `select` list is refused here for the same
 * reason and with the same message it would be refused there.
 */
export function validateOptionValues(
  raw: unknown,
  optionFields: readonly ResolvedContentField[],
): OptionValues {
  if (raw !== undefined && raw !== null && (typeof raw !== "object" || Array.isArray(raw))) {
    throw new ValidationError({ optionValues: "field.invalid" });
  }
  const values = (raw ?? {}) as Record<string, unknown>;
  const fields: Record<string, string> = {};

  const declared = new Set(optionFields.map((f) => f.key));
  for (const key of Object.keys(values)) {
    // Rendered here, not left as a key: a `details.fields` value is localised
    // with the ERROR's params, and this one is thrown with none — so the key's
    // `{field}` would reach the panel as a brace, once per undeclared option.
    if (!declared.has(key)) {
      fields[key] = fieldMessage({
        messageKey: "inventory.option_not_declared",
        params: { field: key },
      });
    }
  }

  const out: Record<string, unknown> = {};
  for (const field of optionFields) {
    const outcome = validateFieldValue(
      {
        key: field.key,
        label: field.label,
        type: field.type.toLowerCase(),
        // Every axis is required: a unit that does not say which size it is
        // cannot be picked off a shelf, and "unset" is not a variant.
        required: true,
        config: (field.config ?? null) as Record<string, unknown> | null,
      },
      values[field.key],
    );
    if (!outcome.ok) {
      // `fieldErrors` and not the bare key, for the same reason and because two
      // of the rejections a field validator produces carry params of their own
      // (`field.unknown_type`, `field.hidden_not_writable`).
      Object.assign(fields, fieldErrors(field.key, outcome));
      continue;
    }
    if (!("omit" in outcome)) out[field.key] = outcome.value;
  }

  if (Object.keys(fields).length > 0) throw new ValidationError(fields);
  return out;
}

/**
 * A stable identity for one combination of option values, stored on the unit
 * (`option_signature`) and held unique among a product's live units by the
 * database (M79 T79.2, D79.4).
 *
 * Keys are sorted, so `{size, colour}` and `{colour, size}` are one combination
 * rather than two — which is the whole point of deriving the key rather than
 * trusting insertion order from a JSON body. A string value is trimmed and in
 * NFC, so two spellings of one option are one; its case is kept, because the
 * option list declares it. The empty combination is `''`: a product has at
 * most one live unit with no options.
 *
 * The parts are joined by U+001F, the unit separator. It was U+0000 until the
 * signature had to be stored: Postgres holds no NUL in a `text`. (The
 * migration that backfilled the column wrote the same string in SQL; it was
 * folded into the baseline at the final squash, which carries no backfill.)
 */
export function optionSignature(values: OptionValues): string {
  return (
    Object.keys(values)
      // Byte order, as the migration's `COLLATE "C"`: a field key is ASCII.
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      .map((key) => `${key}=${JSON.stringify(normalised(values[key]))}`)
      .join("\u001f")
  );
}

function normalised(value: unknown): unknown {
  return typeof value === "string" ? value.trim().normalize("NFC") : value;
}
