import { CAPABILITIES } from "../../authz/capabilities.js";
import { isKernelWidgetCategory, isModuleWidgetCategory } from "./categories.js";
import type { DashboardWidgetDefinition } from "./types.js";

/**
 * The global fallback cache lifetime for a widget that doesn't declare its own
 * `cacheTtlSeconds`. A soft refresh serves cache within this window; a hard
 * refresh always bypasses it. Kept modest so an un-tuned widget still feels
 * live while shielding the DB from repeated dashboard polls.
 */
export const DEFAULT_WIDGET_CACHE_TTL = 60;

/** Same dotted-snake_case shape the notification-event registry enforces. */
const KEY_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;

/**
 * Validates and freezes a single widget definition. Throwing here means a
 * developer mistake surfaces at module load (fail fast), never at resolve time
 * on an admin's dashboard.
 */
/** A message key: a namespace, a dot, and the rest (`dashboard_widget.users_signups.title`). */
const MESSAGE_KEY = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;

export function defineDashboardWidget(def: DashboardWidgetDefinition): DashboardWidgetDefinition {
  if (!KEY_PATTERN.test(def.key)) {
    throw new Error(`Dashboard widget key must be dotted snake_case: "${def.key}"`);
  }
  if (!def.title.trim()) {
    throw new Error(`Dashboard widget "${def.key}" needs a title.`);
  }
  for (const [field, key] of [
    ["titleKey", def.titleKey],
    ["descriptionKey", def.descriptionKey],
  ] as const) {
    if (key !== undefined && !MESSAGE_KEY.test(key)) {
      throw new Error(
        `Dashboard widget "${def.key}" ${field} must be a dotted message key: "${key}"`,
      );
    }
  }
  if (def.descriptionKey !== undefined && def.description === undefined) {
    throw new Error(`Dashboard widget "${def.key}" has a descriptionKey and no description.`);
  }
  if (!def.icon.trim()) {
    throw new Error(`Dashboard widget "${def.key}" needs an icon.`);
  }
  if (def.sizes.length === 0) {
    throw new Error(`Dashboard widget "${def.key}" must declare at least one size.`);
  }
  // The catalogue answers by category (M76 D76.4), so a widget's category is
  // where it stands, and one outside the vocabulary would stand nowhere. The
  // kernel's fifteen, or a key in a module's shape (M81 T81.19): whether a
  // module's is declared is the composition's to say.
  if (!isKernelWidgetCategory(def.category) && !isModuleWidgetCategory(def.category)) {
    throw new Error(
      `Dashboard widget "${def.key}" has an unknown category: "${String(def.category)}".`,
    );
  }
  if (def.capability !== null && !CAPABILITIES.includes(def.capability)) {
    throw new Error(
      `Dashboard widget "${def.key}" references an unknown capability: "${def.capability}"`,
    );
  }
  // The widget-specific config layer is gated by `configurable`. The standard
  // per-admin overrides (title/color/size) are separate and always available.
  if (def.configurable && !def.configSchema) {
    throw new Error(`Dashboard widget "${def.key}" is configurable but declares no configSchema.`);
  }
  if (!def.configurable && (def.configSchema || def.defaultConfig)) {
    throw new Error(`Dashboard widget "${def.key}" is not configurable but declares config.`);
  }
  if (def.cacheTtlSeconds !== undefined && def.cacheTtlSeconds <= 0) {
    throw new Error(`Dashboard widget "${def.key}" cacheTtlSeconds must be a positive number.`);
  }
  if (def.answersFor && (def.answersFor.kind === "self") !== (def.selfScoped === true)) {
    throw new Error(
      `Dashboard widget "${def.key}" answers for "self" exactly when it is selfScoped.`,
    );
  }
  return Object.freeze(def);
}

/** A widget's effective cache lifetime (its own TTL or the global default). */
export function effectiveCacheTtl(def: DashboardWidgetDefinition): number {
  return def.cacheTtlSeconds ?? DEFAULT_WIDGET_CACHE_TTL;
}
