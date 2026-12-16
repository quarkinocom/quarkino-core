import { prisma } from "../database/prisma.js";
import { RecipeStepError } from "./refs.js";

/**
 * The roles a recipe's account may hold (M71 T71.8): system roles below the
 * level of `super_admin`. A recipe makes demonstration staff, never somebody
 * who can grant roles.
 *
 * The system has no rank to grant from, so this ceiling is the rank check.
 * The `user` kind asks it when it plans, so a step naming a role it may not
 * grant plans invalid; the engine asks it again at the grant, which it holds
 * and hands to a demonstration kind through the step's context (M76 D76.9).
 */
export const RECIPE_ROLE_CEILING = 80;

/** Refuses, naming it, a role that is missing, custom, or at the ceiling or above. */
export async function assertGrantable(keys: readonly string[]): Promise<void> {
  if (keys.length === 0) return;
  const roles = await prisma.role.findMany({
    where: { key: { in: [...keys] } },
    select: { key: true, isSystem: true, level: true },
  });
  const byKey = new Map(roles.map((role) => [role.key, role]));
  for (const key of keys) {
    const role = byKey.get(key);
    if (!role) throw new RecipeStepError(`no role "${key}"`);
    if (!role.isSystem) {
      throw new RecipeStepError(`"${key}" is a custom role; a recipe grants system roles only`);
    }
    if (role.level >= RECIPE_ROLE_CEILING) {
      throw new RecipeStepError(`"${key}" can grant roles, which a recipe's account may not`);
    }
  }
}
