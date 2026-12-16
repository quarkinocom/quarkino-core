import { KERNEL_ID } from "../modules/define.js";
import type { CompositionUnit } from "../modules/types.js";
import type { Recipe } from "./types.js";
import { describeProblems, validateRecipe } from "./validate.js";
import { recipeVocabulary, vocabularyOfUnits, type RecipeVocabulary } from "./vocabulary.js";
import { reachOf } from "./compose.js";

/**
 * The recipes the kernel and the modules ship (M71 T71.9), by id.
 *
 * A recipe lives beside the module it belongs to and reaches the engine
 * through that module's manifest (`contributes.recipes`), the way its
 * reference data does. The set is validated as one, on first read, so a
 * mistake fails before any step runs:
 *
 * - a recipe the schema refuses, with every problem;
 * - an id shipped twice;
 * - a module's recipe that does not require its module, which disabling the
 *   module would then not block;
 * - a required recipe nothing ships;
 * - a step that is not `optional` and whose kind belongs to a unit the recipe
 *   neither requires nor ships from (S1, M76 D76.9): where that unit is off
 *   the step would block the whole recipe, and nothing in the document says
 *   it may.
 *
 * Every unit's recipes are read, enabled or not: a disabled module's recipe
 * still plans, as `blocked`, which is how an operator learns what it needs.
 *
 * Built from the units it is given, and importing no registry: the kernel's
 * `/admin/system/extension-points` (M74 T74.5) lists a selection's recipes
 * from inside the kernel's own manifest, and reaching `modules/index.ts` from
 * there is a cycle that leaves the kernel undefined to whoever loads the
 * manifest first. `first-party.ts` reads every unit's, through the registry.
 */

export interface FirstPartyRecipe {
  recipe: Recipe;
  /** The unit that ships it. */
  owner: string;
}

export function buildRecipeRegistry(
  units: readonly (Pick<CompositionUnit, "id" | "contributes"> &
    Partial<Pick<CompositionUnit, "dependsOn">>)[],
  /** The kinds the recipes are validated against: the composition's, where none is given. */
  vocabulary?: RecipeVocabulary,
): ReadonlyMap<string, FirstPartyRecipe> {
  const byId = new Map<string, FirstPartyRecipe>();
  for (const unit of units) {
    for (const document of unit.contributes.recipes ?? []) {
      const checked = validateRecipe(document, vocabulary);
      if (!checked.ok) {
        const id = (document as { id?: unknown }).id;
        throw new Error(
          [
            `The recipe "${String(id)}" of "${unit.id}" is not valid:`,
            ...describeProblems(checked.problems),
          ].join("\n"),
        );
      }
      const { recipe } = checked;
      const kinds = (vocabulary ?? recipeVocabulary()).kinds;
      const reach = reachOf(unit, units);
      const required = new Set(recipe.requires?.modules ?? []);
      for (const step of recipe.steps) {
        const owner = kinds.get(step.kind)?.owner;
        if (owner === undefined || step.optional === true) continue;
        if (reach.has(owner) || required.has(owner)) continue;
        throw new Error(
          `The recipe "${recipe.id}" of "${unit.id}" has the step "${step.key}", a ` +
            `"${step.kind}", which is "${owner}"'s. Require "${owner}", or mark the step optional.`,
        );
      }
      const first = byId.get(recipe.id);
      if (first) {
        throw new Error(
          `The recipe "${recipe.id}" is shipped twice: by "${first.owner}" and by "${unit.id}".`,
        );
      }
      if (unit.id !== KERNEL_ID && !(recipe.requires?.modules ?? []).includes(unit.id)) {
        throw new Error(
          `The recipe "${recipe.id}" of "${unit.id}" does not require "${unit.id}", so ` +
            "disabling the module would not block it.",
        );
      }
      byId.set(recipe.id, { recipe, owner: unit.id });
    }
  }
  for (const { recipe, owner } of byId.values()) {
    for (const required of recipe.requires?.recipes ?? []) {
      if (!byId.has(required)) {
        throw new Error(
          `The recipe "${recipe.id}" of "${owner}" requires "${required}", which nothing ships.`,
        );
      }
    }
  }
  return byId;
}

/**
 * The `recipes` slot's rule over the composed list (S1): every recipe the
 * known units ship is valid against the vocabulary those units compose, so a
 * shipped recipe naming a kind nobody ships stops the boot instead of the
 * first read. Checked where every known unit is composed, as the kinds'
 * document is compiled: the composition of the enabled ones is always composed
 * beside it, and would validate the same documents a second time.
 *
 * A recipe that requires a module this process does not know is left out, and
 * so is one requiring it: it can never apply here, its plan says which module
 * it lacks, and it is written in that module's kinds, which nobody here could
 * check it against. Content's `showcase` requires engagement, and an instance
 * built without engagement still boots.
 */
export function assertShippedRecipes(
  units: readonly Pick<CompositionUnit, "id">[],
  known: readonly (Pick<CompositionUnit, "id" | "contributes"> &
    Partial<Pick<CompositionUnit, "dependsOn">>)[],
): void {
  const composed = new Set(units.map((unit) => unit.id));
  if (!known.every((unit) => composed.has(unit.id))) return;
  const ids = new Set(known.map((unit) => unit.id));
  type Requiring = { id?: unknown; requires?: { modules?: unknown; recipes?: unknown } };
  const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
  const out = new Set<unknown>();
  const shipped = known.flatMap((unit) => (unit.contributes.recipes ?? []) as Requiring[]);
  for (let grew = true; grew;) {
    grew = false;
    for (const recipe of shipped) {
      if (out.has(recipe.id)) continue;
      const lacks =
        list(recipe.requires?.modules).some((id) => !ids.has(id as string)) ||
        list(recipe.requires?.recipes).some((id) => out.has(id));
      if (lacks) {
        out.add(recipe.id);
        grew = true;
      }
    }
  }
  buildRecipeRegistry(
    known.map((unit) => ({
      ...unit,
      contributes: {
        ...unit.contributes,
        recipes: (unit.contributes.recipes ?? []).filter(
          (recipe) => !out.has((recipe as Requiring).id),
        ),
      },
    })),
    vocabularyOfUnits(known),
  );
}
