import { currentComposition, NothingComposedError } from "../../modules/composed.js";
import type { ModelDeclaration, OwnedModel } from "./define.js";

/**
 * Every model the units the composition knows declare, enabled or not, with
 * the unit that declares it (M72 T72.7, M76 D76.4).
 *
 * A module that is off still has its tables, so the data registries (who owns
 * a row, what is a person's data, what history is kept, what is purged, which
 * export section renders it) govern its models wherever the core runs: they
 * read the known units, never only the running ones. The kernel keeps no list
 * of the modules' models; where nothing is composed, a registry is refused by
 * name. A module from outside the core that declares a model is governed the
 * same way, as the one that declares it.
 */
const byOwned = new WeakMap<object, readonly OwnedModel[]>();

export function knownModels(): readonly OwnedModel[] {
  const composition = currentComposition();
  if (!composition) throw new NothingComposedError("models");
  const owned = (composition.known ?? composition).slot<ModelDeclaration>("models").owned;
  let models = byOwned.get(owned);
  if (!models) {
    models = Object.freeze(
      owned.map(({ owner, entry }) => Object.freeze({ owner, declaration: entry })),
    );
    byOwned.set(owned, models);
  }
  return models;
}

/**
 * A registry derived from the known models: `build` runs once per list of them,
 * the first time a read meets it, and its refusals are the registry's own.
 */
export function fromKnownModels<R>(build: (owned: readonly OwnedModel[]) => R): () => R {
  const built = new WeakMap<readonly OwnedModel[], R>();
  return () => {
    const owned = knownModels();
    let registry = built.get(owned);
    if (registry === undefined) {
      registry = build(owned);
      built.set(owned, registry);
    }
    return registry;
  };
}

/** The models `units` declare, with each one's unit: what a composition's check builds from. */
export function modelsDeclaredBy(
  units: readonly {
    readonly id: string;
    readonly contributes: { readonly models?: readonly ModelDeclaration[] };
  }[],
): readonly OwnedModel[] {
  return units.flatMap((unit) =>
    (unit.contributes.models ?? []).map((declaration) => ({ owner: unit.id, declaration })),
  );
}
