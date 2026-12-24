import { NotFoundError } from "../../utils/app-error.js";
import type { CapabilitySet } from "../authz/capabilities.js";
import { assertEnabledLocale } from "./locale-settings.js";
import { loadEntityTranslations } from "./translation-store.js";
import { entitySource, translatableFields, type SourceRow } from "./translatable-registry.js";
import type { TranslatableField } from "../../i18n/translatable.js";

/**
 * Translation-coverage reporting for the admin dashboard (M28 T28.9): for one
 * entityType + locale, how many entities are fully translated and which are
 * missing which fields. Computed with batched queries only — all rows in one
 * read, all translations in one batched load — never per-entity round-trips.
 */

const DEFAULT_MISSING_LIMIT = 200;

export interface CoverageGap {
  id: string;
  /** What an operator knows the record by, in the language it was written in. */
  name: string | null;
  missingFields: string[];
}

export interface CoverageReport {
  entityType: string;
  locale: string;
  total: number;
  translated: number;
  /** Entities missing at least one field, capped at `limit` (high-cardinality). */
  missing: CoverageGap[];
}

/**
 * A record's own name: the first of its type's text fields that holds words
 * (a term's `name`, a field's `label`), or its key where none does. Read off
 * the row the report has loaded, so naming a gap costs no read.
 */
function nameOf(row: SourceRow, textFields: readonly TranslatableField[]): string | null {
  for (const { field } of textFields) {
    const value = row[field];
    if (typeof value === "string" && value.trim() !== "") return value;
  }
  return typeof row.key === "string" ? row.key : null;
}

/**
 * A field "needs translation" for coverage only when its base value is a
 * non-empty string (an unset/optional field is not counted against coverage).
 * `json-labels` option maps are excluded — their coverage is fuzzy per-option.
 */
export async function getCoverage(
  entityType: string,
  locale: string,
  organizationId: string,
  capabilities: CapabilitySet,
  opts: { limit?: number } = {},
): Promise<CoverageReport> {
  const source = entitySource(entityType);
  if (!source) {
    throw new NotFoundError({
      messageKey: "translation.entity_type_not_translatable",
      params: { entityType },
    });
  }
  await assertEnabledLocale(locale, "locale");
  const limit = Math.min(Math.max(opts.limit ?? DEFAULT_MISSING_LIMIT, 1), 1000);

  const textFields = translatableFields(entityType).filter((f) => (f.kind ?? "text") === "text");
  const rows = (await source.loadAll(organizationId)).filter(
    (row) => !source.allows || source.allows(row, capabilities),
  );
  const ids = rows.map((r) => source.idOf(r));
  const bundle = await loadEntityTranslations(entityType, ids);

  let translated = 0;
  const missing: CoverageGap[] = [];
  for (const row of rows) {
    const id = source.idOf(row);
    const translations = bundle.get(id) ?? {};
    const missingFields: string[] = [];
    for (const spec of textFields) {
      const baseVal = row[spec.field];
      if (typeof baseVal === "string" && baseVal.length > 0) {
        const value = translations[spec.field]?.[locale];
        if (!(typeof value === "string" && value.length > 0)) missingFields.push(spec.field);
      }
    }
    if (missingFields.length === 0) translated += 1;
    else missing.push({ id, name: nameOf(row, textFields), missingFields });
  }

  return { entityType, locale, total: rows.length, translated, missing: missing.slice(0, limit) };
}
