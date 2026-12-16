import type { InstanceScoped, OrganizationScoped } from "../../services/authz/scoped-tables.js";
import type { HoldsNothing } from "../../services/privacy/personal-data.js";
import type {
  PurgeableTable,
  PurgeWindow,
  RetainedTable,
} from "../../services/retention/policy.js";

/**
 * The words a model's classification is written in (M72 T72.7): which
 * organisation owns a row, whether it is data about a person, and when it may
 * be deleted.
 *
 * Here rather than beside each registry, so a module's model declarations and
 * the kernel's registries write them the same way without importing each
 * other: each registry reads every module's declarations, and a declaration
 * that imported its registry back would be a cycle. Imports types and nothing
 * else.
 */

/** Rows belong to one organisation: their own `organization_id`, or `via` the parent they point at. */
export function scoped(via: string | null = null): OrganizationScoped {
  return { scope: "organization", via };
}

/** Rows belong to the instance, and why. */
export function global_(reason: string): InstanceScoped {
  return { scope: "instance", reason };
}

/** Never deleted on a clock. */
export function retained(note?: string): RetainedTable {
  return { class: "retained", ...(note ? { note } : {}) };
}

/** Expires: why deleting it loses nothing anybody can be asked for, and the window. */
export function purgeable(reason: string, window: PurgeWindow): PurgeableTable {
  return { class: "purgeable", reason, window };
}

/** Holds nothing about a person. */
export const NO: HoldsNothing = Object.freeze({ holds: "none" });
