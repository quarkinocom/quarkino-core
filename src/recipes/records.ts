import { createHash } from "node:crypto";
import { canonical } from "../data/reference/ledger.js";
import { CAPABILITIES, type CapabilitySet } from "../services/authz/capabilities.js";
import type { RemovalContext } from "./define.js";

/**
 * What every unit's record specs share (M71 T71.8, D71.3; M76 D76.9). The
 * specs themselves are the units', each contributed through `recipeRecords`
 * by the unit that declares its model.
 *
 * `removeRecipe` walks an application's records newest first and, for each,
 * asks the record spec of its model (`recipeRecords`, from the unit that
 * declares the model):
 *
 * 1. reads the row as `snapshot` describes it, and compares its hash with the
 *    one recorded when the step finished. A row somebody edited is kept;
 * 2. asks `dependents` whether anything the recipe did not make hangs off it
 *    (an item an operator added to a recipe's menu, an entry tagged with a
 *    recipe's term). If so it is kept, because the delete would take those too;
 * 3. takes it back through the same service the admin API uses, which may
 *    still refuse (a form with submissions), and a refusal keeps it too.
 *
 * A snapshot leaves out what changes without anyone editing: timestamps, and
 * an entry's counters and trending scores.
 */

export type { RemovalContext } from "./define.js";

type Row = Record<string, unknown>;

const ALWAYS_VOLATILE = ["createdAt", "updatedAt"];

/** A row without what changes when nobody edits it, and without `extra`. */
export function without(row: Row | null, extra: readonly string[] = []): Row | null {
  if (!row) return null;
  const drop = new Set([...ALWAYS_VOLATILE, ...extra]);
  return Object.fromEntries(Object.entries(row).filter(([key]) => !drop.has(key)));
}

/** The hash a record is compared on. */
export function contentHash(snapshot: Row): string {
  return createHash("sha256").update(canonical(snapshot)).digest("hex");
}

/** A recipe writes as the system, which may write any group's setting. */
export const EVERY_CAPABILITY: CapabilitySet = new Set(CAPABILITIES);

/** How many of `ids` are not this recipe's. */
export function foreign(model: string, ids: readonly string[], removal: RemovalContext): number {
  return ids.filter((id) => !removal.ours.has(`${model}:${id}`)).length;
}
