import { CAPABILITIES } from "../authz/capabilities.js";
import type { AdminSearchProviderDefinition } from "./types.js";

const KEY_PATTERN = /^[a-z][a-z0-9_]*$/;
/** A message key: a namespace, a dot, and the rest (`helpdesk.search.group`). */
const MESSAGE_KEY = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;

/**
 * Validates and freezes a search provider (fail fast at module load). Every
 * provider MUST declare a real capability — an ungated provider would let any
 * admin search a resource they can't manage.
 */
export function defineAdminSearchProvider(
  def: AdminSearchProviderDefinition,
): AdminSearchProviderDefinition {
  if (!KEY_PATTERN.test(def.key)) {
    throw new Error(`Admin search provider key must be snake_case: "${def.key}"`);
  }
  if (!def.label.trim()) throw new Error(`Admin search provider "${def.key}" needs a label.`);
  if (def.labelKey !== undefined && !MESSAGE_KEY.test(def.labelKey)) {
    throw new Error(
      `Admin search provider "${def.key}" labelKey must be a dotted message key: "${def.labelKey}"`,
    );
  }
  if (!def.type.trim()) throw new Error(`Admin search provider "${def.key}" needs a type.`);
  if (!Number.isInteger(def.order) || def.order < 0) {
    throw new Error(
      `Admin search provider "${def.key}" needs an order, a whole number from 0: where its group stands among the results.`,
    );
  }
  if (!CAPABILITIES.includes(def.capability)) {
    throw new Error(
      `Admin search provider "${def.key}" references an unknown capability: "${def.capability}"`,
    );
  }
  return Object.freeze(def);
}
