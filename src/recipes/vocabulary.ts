import type { Owned } from "../modules/compose-registry.js";
import { currentComposition, NothingComposedError, type Composition } from "../modules/composed.js";
import { composedSchema, type ComposedSchema } from "./compose.js";
import type { RecipeSchemaDef, RecordSpec, StepKind } from "./define.js";
import type { CompositionUnit } from "../modules/types.js";

/**
 * The recipe vocabulary where this runs (M76 T76.2, D76.9): every kind and
 * record spec the units the composition knows contribute, enabled or not, and
 * the document they compose, compiled.
 *
 * Known rather than enabled, as the data registries read the models (D76.4): a
 * disabled module's recipe validates, and its steps plan as blocked; a row of
 * its model is taken back through its record spec, as its exports and its
 * retention outlive the switch too. Where nothing is composed the read is
 * refused, naming the rule, as every registry whose entries are the units' is.
 */

export interface RecipeVocabulary extends ComposedSchema {
  /** Every kind, by its id, with the unit it belongs to and blocks with where that unit is off. */
  readonly kinds: ReadonlyMap<string, Owned<StepKind>>;
  /** Every record spec, by its model, with the unit that declares the model. */
  readonly records: ReadonlyMap<string, Owned<RecordSpec>>;
}

const byKinds = new WeakMap<object, RecipeVocabulary>();

export function recipeVocabulary(
  composition: Composition | undefined = currentComposition(),
): RecipeVocabulary {
  if (!composition) throw new NothingComposedError("recipeStepKinds");
  const known = composition.known ?? composition;
  const composed = known.slot<StepKind>("recipeStepKinds").owned;
  let vocabulary = byKinds.get(composed);
  if (!vocabulary) {
    const kinds = composed;
    const records = known.slot<RecordSpec>("recipeRecords").owned;
    vocabulary = Object.freeze({
      ...composedSchema(
        known.slot<RecipeSchemaDef>("recipeSchemaDefs").entries,
        kinds.map((owned) => owned.entry),
      ),
      kinds: new Map(kinds.map((owned) => [owned.entry.kind, owned])),
      records: new Map(records.map((owned) => [owned.entry.model, owned])),
    });
    byKinds.set(composed, vocabulary);
  }
  return vocabulary;
}

/**
 * The vocabulary of exactly `known`, read off their manifests rather than a
 * composition: what the `recipes` slot validates a shipped recipe against
 * while those units are still being composed (S1).
 */
export function vocabularyOfUnits(
  known: readonly Pick<CompositionUnit, "id" | "contributes">[],
): RecipeVocabulary {
  const owned = <T>(read: (unit: (typeof known)[number]) => readonly T[] | undefined) =>
    known.flatMap((unit) => (read(unit) ?? []).map((entry) => ({ owner: unit.id, entry })));
  const kinds = owned((unit) => unit.contributes.recipeStepKinds);
  const records = owned((unit) => unit.contributes.recipeRecords);
  return Object.freeze({
    ...composedSchema(
      known.flatMap((unit) => unit.contributes.recipeSchemaDefs ?? []),
      kinds.map((item) => item.entry),
    ),
    kinds: new Map(kinds.map((item) => [item.entry.kind, item])),
    records: new Map(records.map((item) => [item.entry.model, item])),
  });
}
