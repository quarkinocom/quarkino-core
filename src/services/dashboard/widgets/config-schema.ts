import { namedInRefusal, ruleBroken } from "../../../i18n/filter-labels.js";
import { BadRequestError } from "../../../utils/app-error.js";
import { coerceSchemaValue } from "../../../utils/tiny-schema.js";
import type { DashboardWidgetDefinition } from "./types.js";

/**
 * Widget-config validation (M19). A widget's `configSchema` is a deliberately
 * tiny JSON-schema subset (type · enum · min/max · required · additional-
 * Properties) — the codebase hand-writes its validation engines rather than
 * pulling in Ajv, so this mirrors that "handwriting". Two entry points:
 *
 *  - `validateConfig` — STRICT (save time): throws `BadRequestError` on any
 *    unknown key / wrong type / out-of-enum / out-of-range / missing required.
 *  - `resolveConfig` — LENIENT (read/compose time): never throws; a stored
 *    value that no longer fits the (possibly changed) schema falls back to the
 *    default, so a schema drift can never 500 an admin's dashboard.
 *
 * Both merge the incoming values over the widget's `defaultConfig`.
 *
 * The per-value coercion is `utils/tiny-schema.ts`, shared with the report
 * engine's filter validation (M43) — one table, so the two cannot disagree
 * about what "integer" means.
 */

/** Strict validation for a save — returns the merged config or throws 400. */
export function validateConfig(
  def: DashboardWidgetDefinition,
  rawConfig: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  const input = rawConfig ?? {};
  if (!def.configurable || !def.configSchema) {
    if (Object.keys(input).length > 0) {
      throw new BadRequestError({
        messageKey: "dashboard.widget_no_config",
        params: { widget: def.key },
      });
    }
    return {};
  }
  const schema = def.configSchema;
  const widget = { key: def.key, label: def.title, labelKey: def.titleKey };
  const merged: Record<string, unknown> = { ...(def.defaultConfig ?? {}) };

  for (const [key, value] of Object.entries(input)) {
    const prop = schema.properties[key];
    if (!prop) {
      if (schema.additionalProperties === false) {
        throw new BadRequestError({
          messageKey: "dashboard.widget_unknown_config_option",
          ...namedInRefusal({ widget, option: { key } }),
          details: { widget: def.key, option: key },
        });
      }
      merged[key] = value;
      continue;
    }
    const res = coerceSchemaValue(prop, value);
    if (!res.ok)
      throw new BadRequestError({
        messageKey: "dashboard.widget_config_invalid",
        ...namedInRefusal(
          { widget, option: { ...prop, key } },
          { reason: ruleBroken(prop, res.rule) },
        ),
        details: { widget: def.key, option: key },
      });
    merged[key] = res.value;
  }

  for (const key of schema.required ?? []) {
    if (merged[key] === undefined) {
      throw new BadRequestError({
        messageKey: "dashboard.widget_config_required",
        ...namedInRefusal({ widget, option: { ...schema.properties[key], key } }),
        details: { widget: def.key, option: key },
      });
    }
  }
  return merged;
}

/** Lenient merge for read/compose — invalid stored values drop to the default. */
export function resolveConfig(
  def: DashboardWidgetDefinition,
  storedConfig: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...(def.defaultConfig ?? {}) };
  if (!def.configurable || !def.configSchema || !storedConfig) return merged;

  const schema = def.configSchema;
  for (const [key, value] of Object.entries(storedConfig)) {
    const prop = schema.properties[key];
    if (!prop) {
      if (schema.additionalProperties !== false) merged[key] = value;
      continue;
    }
    const res = coerceSchemaValue(prop, value);
    if (res.ok) merged[key] = res.value; // else keep the default
  }
  return merged;
}
