import { composeUnits } from "../modules/composition.js";
import { MODULES } from "../modules/index.js";
import type { Recipe } from "./types.js";
import { buildRecipeRegistry, type FirstPartyRecipe } from "./registry.js";
import { recipeVocabulary } from "./vocabulary.js";

/** The recipes the kernel and the modules ship (`registry.ts`), read once. */
let registry: ReadonlyMap<string, FirstPartyRecipe> | undefined;

/**
 * Every first-party recipe, by id: validated against the kinds of the units
 * that ship them (M76 D76.9), wherever it is first read, a command's parsing
 * included, which runs before it composes the instance's own.
 */
export function firstPartyRecipes(): ReadonlyMap<string, FirstPartyRecipe> {
  registry ??= buildRecipeRegistry(MODULES.units, recipeVocabulary(composeUnits(MODULES.units)));
  return registry;
}

/** The first-party recipe `id`, or null. The engine's loader when the caller names none. */
export function loadFirstPartyRecipe(id: string): Recipe | null {
  return firstPartyRecipes().get(id)?.recipe ?? null;
}
