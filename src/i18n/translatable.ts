import type { EntityTranslations } from "../repositories/i18n/translation.repository.js";

/**
 * The shape of a small model's localizable fields (M28 T28.2), and the pure
 * resolve/merge helpers the read and write paths share. `Entry` is
 * row-per-locale sisterhood and has no fields here. Adding a field to localize
 * is one line in its type's definition (+ wiring its read path) — never a
 * migration, and never a schema change to add a language.
 *
 * WHICH types and fields are translatable is not listed here since M76 T76.2
 * (#1318): each unit contributes its own (`defineTranslatable`,
 * `services/i18n/translatable-define.ts`) through the kernel's `translatables`
 * slot, and `services/i18n/translatable-registry.ts` answers for the composed
 * ones. A read path hands {@link mergeRecord} its own type's fields, so it reads
 * no registry and runs the same wherever it runs.
 *
 * Derived, non-authored fields (a resource's per-locale `urlEncode`) live in the
 * translation table too, but are managed directly by their owning service (with
 * a freeze-after-publish rule, D5) rather than being freely writable through the
 * generic translate seam — so they are intentionally in no definition.
 */

/** How a translatable field's value is shaped + validated. */
export type TranslatableKind = "text" | "json-labels";

export interface TranslatableField {
  /** The base column name on the model (also the translation-store `field`). */
  field: string;
  /** `text` (default) = a plain string; `json-labels` = a value→label map. */
  kind?: TranslatableKind;
  /** Max length for a `text` value (author guardrail). */
  maxLength?: number;
}

/** A non-empty string, or undefined — so blanks fall through the resolve chain. */
function nonEmpty(v: string | undefined): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

/**
 * Resolve one field's value for a locale: requested-locale translation →
 * default-locale translation → the base column. Never returns empty — a blank
 * translation is treated as absent so the reader always sees *something*. This
 * is the attribute-level fallback (D2); whole-page Entry content does NOT fall
 * back across locales (that's the sisterhood layer, T28.5).
 */
export function resolveField(
  base: string,
  translations: EntityTranslations,
  field: string,
  locale: string,
  defaultLocale: string,
): string {
  const byLocale = translations[field] ?? {};
  return nonEmpty(byLocale[locale]) ?? nonEmpty(byLocale[defaultLocale]) ?? base;
}

/**
 * Return a copy of a base row with each of `fields` that is *text* resolved for
 * the locale (fallback → default → base). The fields are the caller's own
 * type's, from its definition. `json-labels` fields (e.g. a spec
 * key's option map) are not scalar columns, so they're left untouched here and
 * localized by their caller via {@link resolveOptionLabels}.
 */
export function mergeRecord<T extends Record<string, unknown>>(
  base: T,
  translations: EntityTranslations,
  fields: readonly TranslatableField[],
  locale: string,
  defaultLocale: string,
): T {
  const out: Record<string, unknown> = { ...base };
  for (const spec of fields) {
    if (spec.kind === "json-labels") continue;
    const baseVal = base[spec.field];
    // A translatable string column, or a NULLABLE one that's currently null — a
    // translation must still surface even when the base is unset (e.g. a form's
    // optional ack copy). A non-string, non-null value (number/bool) is left be.
    if (typeof baseVal === "string" || baseVal === null || baseVal === undefined) {
      const resolved = resolveField(
        typeof baseVal === "string" ? baseVal : "",
        translations,
        spec.field,
        locale,
        defaultLocale,
      );
      // Preserve the original nullish base when nothing (translation or base)
      // resolved, so an absent field stays absent rather than becoming "".
      out[spec.field] = resolved !== "" ? resolved : (baseVal ?? null);
    }
  }
  return out as T;
}

/**
 * Localize a `value → label` option map for one locale: each source option
 * value keeps its label unless a translation overrides it (fallback → default →
 * source label). Used for `SpecKey.options` / SELECT settings (T28.7/T28.8).
 */
export function resolveOptionLabels(
  sourceLabels: Record<string, string>,
  translations: EntityTranslations,
  field: string,
  locale: string,
  defaultLocale: string,
): Record<string, string> {
  const translated = parseLabelMap(translations[field]?.[locale]);
  const translatedDefault = parseLabelMap(translations[field]?.[defaultLocale]);
  const out: Record<string, string> = {};
  for (const [value, label] of Object.entries(sourceLabels)) {
    out[value] = nonEmpty(translated[value]) ?? nonEmpty(translatedDefault[value]) ?? label;
  }
  return out;
}

/** Parse a stored `json-labels` value (a JSON string→string map), tolerantly. */
function parseLabelMap(raw: string | undefined): Record<string, string> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) if (typeof v === "string") out[k] = v;
    return out;
  } catch {
    return {};
  }
}
