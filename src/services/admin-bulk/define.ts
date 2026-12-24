import { CAPABILITIES } from "../authz/capabilities.js";
import { isAdminResource } from "../admin/admin-resources.js";
import type { BulkActionDefinition, BulkParam } from "./types.js";

/** The note an action keeps beside each change it makes, where the single-record route takes one. */
export const NOTE_PARAM: BulkParam = Object.freeze({
  key: "note",
  type: "string",
  required: false,
  description: "Why, kept with each record's change.",
});

const ACTION_PATTERN = /^[a-z][a-z0-9_]*$/;

/** Validates and freezes a bulk action definition (fail fast at module load). */
export function defineBulkAction(def: BulkActionDefinition): BulkActionDefinition {
  if (!isAdminResource(def.resource)) {
    throw new Error(`Bulk action references an unknown resource: "${def.resource}"`);
  }
  if (!ACTION_PATTERN.test(def.action)) {
    throw new Error(`Bulk action must be snake_case: "${def.action}"`);
  }
  if (!def.label.trim())
    throw new Error(`Bulk action "${def.resource}:${def.action}" needs a label.`);
  if (!CAPABILITIES.includes(def.capability)) {
    throw new Error(
      `Bulk action "${def.resource}:${def.action}" references an unknown capability: "${def.capability}"`,
    );
  }
  if (typeof def.check !== "function") {
    throw new Error(
      `Bulk action "${def.resource}:${def.action}" needs a check: the rehearsal asks it, and an action without one would rehearse as all-succeed.`,
    );
  }
  return Object.freeze(def);
}
