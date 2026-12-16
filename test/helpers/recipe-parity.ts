import { expect } from "vitest";
import type { PrismaClient } from "../../src/generated/prisma/client.js";
import { applyRecipe, removeRecipe, type ApplyOptions } from "../../src/recipes/engine.js";
import type { Recipe } from "../../src/recipes/types.js";
import { changedTables, fingerprint, tableDigests } from "./table-fingerprint.js";

/**
 * The first-party recipes' shared contract (M71 T71.9 AC5, AC6): applied
 * twice, nothing changes the second time; applied then removed with no edits,
 * the instance's rows are what they were.
 *
 * "What they were" leaves out, by name and with the reason, what a removal
 * must NOT undo: the record that the apply and the removal happened.
 */

/** Tables an apply-then-remove leaves changed on purpose. */
export const LEFT_BEHIND: Readonly<Record<string, string>> = {
  audit_logs: "the audit trail records the apply and the removal, and is never rewritten",
  change_records: "the change history records every write and its undo, likewise",
  change_fields: "the change history's per-field rows, likewise",
  recipe_applications: "the ledger keeps the application, marked REMOVED",
};

/**
 * For a recipe that publishes an entry, takes a submission or places an order
 * (M76 T76.3): the fact was stated, and taking the row back does not unstate it.
 */
export const FACTS_STATED: Readonly<Record<string, string>> = {
  domain_event_outbox:
    "a domain event stays stated once its transaction committed; the retention sweep prunes the row",
};

/** For a recipe that makes accounts: what taking one back leaves. */
export const ERASED_ACCOUNTS: Readonly<Record<string, string>> = {
  users:
    "an account is erased, never deleted: its row stays as a tombstone with nothing personal left in it",
};

/** The live accounts, which must be exactly what they were once a recipe's are erased. */
export async function liveAccounts(prisma: PrismaClient): Promise<string[]> {
  const users = await prisma.user.findMany({
    where: { deletedAt: null },
    select: { email: true },
    orderBy: { email: "asc" },
  });
  return users.map((user) => user.email!);
}

/**
 * Columns that say WHEN a row was last written, left out of the comparison:
 * a setting the recipe changed is put back to its value, and its `updated_at`
 * truthfully says it was written since.
 */
export const BOOKKEEPING: Readonly<Record<string, readonly string[]>> = {
  settings: ["updated_at"],
};

/** Apply twice and assert the second apply wrote nothing (AC5). */
export async function expectIdempotent(
  prisma: PrismaClient,
  recipe: Recipe,
  options: ApplyOptions = {},
): Promise<void> {
  await applyRecipe(recipe, options);
  const once = await fingerprint(prisma);
  const again = await applyRecipe(recipe, options);
  expect(again.steps.every((step) => step.outcome !== "created")).toBe(true);
  expect(await fingerprint(prisma)).toBe(once);
}

/**
 * Apply, remove, and assert the rows are back (AC6): every table but
 * `LEFT_BEHIND` and `extra` is equal, and those are the tables that changed.
 */
export async function expectRemovedWithoutTrace(
  prisma: PrismaClient,
  recipe: Recipe,
  options: ApplyOptions = {},
  extra: Readonly<Record<string, string>> = {},
): Promise<void> {
  const before = await tableDigests(prisma, { ignore: BOOKKEEPING });
  await applyRecipe(recipe, options);
  const removed = await removeRecipe(recipe.id);
  expect(removed.kept).toEqual([]);
  expect(removed.complete).toBe(true);
  expect(changedTables(before, await tableDigests(prisma, { ignore: BOOKKEEPING }))).toEqual(
    Object.keys({ ...LEFT_BEHIND, ...extra }).sort(),
  );
}
