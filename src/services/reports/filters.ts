import { namedInRefusal, ruleBroken } from "../../i18n/filter-labels.js";
import { BadRequestError } from "../../utils/app-error.js";
import { coerceSchemaValue, schemaDefaults } from "../../utils/tiny-schema.js";
import type { ReportDefinition } from "./types.js";

/**
 * Per-request filter validation (M43 T43.1a AC3).
 *
 * A filter the definition did not declare is REFUSED, not ignored. Silently
 * dropping it is the shape that produces a report whose numbers are right for
 * a question nobody asked: an operator narrows by brand, the engine discards
 * the word, and the total that comes back is the shop's. It is also what makes
 * the cache key complete — a filter the engine never saw cannot be in it.
 *
 * The coercion table is `utils/tiny-schema.ts`, shared with the dashboard's
 * widget config so the two cannot disagree about what "integer" means.
 */
export function validateFilters(
  def: ReportDefinition,
  raw: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  const input = raw ?? {};
  const merged: Record<string, unknown> = schemaDefaults(def.filterSchema);

  for (const [key, value] of Object.entries(input)) {
    if (value === undefined || value === null) continue;
    const prop = def.filterSchema.properties[key];
    if (!prop) {
      throw new BadRequestError({
        messageKey: "report.unknown_filter",
        ...namedInRefusal({ report: def, filter: { key } }),
        details: { report: def.key, filter: key },
      });
    }
    const result = coerceSchemaValue(prop, value);
    if (!result.ok) {
      throw new BadRequestError({
        messageKey: "report.filter_invalid",
        ...namedInRefusal(
          { report: def, filter: { ...prop, key } },
          { reason: ruleBroken(prop, result.rule) },
        ),
        details: { report: def.key, filter: key },
      });
    }
    merged[key] = result.value;
  }

  for (const key of def.filterSchema.required ?? []) {
    if (merged[key] === undefined) {
      throw new BadRequestError({
        messageKey: "report.filter_required",
        ...namedInRefusal({
          report: def,
          filter: { ...def.filterSchema.properties[key], key },
        }),
        details: { report: def.key, filter: key },
      });
    }
  }
  return merged;
}

/**
 * Filters coming off a querystring are strings — `?minUnits=3` is `"3"`.
 *
 * Coerced here rather than in `validateFilters` so the validator stays honest
 * about types for the JSON body path: a run posted as JSON that sends a string
 * where a number is declared is a client bug and is refused, while a
 * querystring has no way to say "number" at all.
 */
export function coerceQueryFilters(
  def: ReportDefinition,
  raw: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    const prop = def.filterSchema.properties[key];
    if (!prop || typeof value !== "string") {
      out[key] = value;
      continue;
    }
    if (prop.type === "boolean")
      out[key] = value === "true" ? true : value === "false" ? false : value;
    else if (prop.type === "number" || prop.type === "integer") {
      const n = Number(value);
      out[key] = value.trim() !== "" && !Number.isNaN(n) ? n : value;
    } else out[key] = value;
  }
  return out;
}
