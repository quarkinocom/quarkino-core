import type { ModelDeclaration, OwnedModel } from "./define.js";
import { fromKnownModels, knownModels } from "./known.js";

/**
 * How a data registry reads the modules' models (M72 T72.7).
 *
 * Each registry keeps the kernel's own classifications in its file and adds
 * the models every unit the composition knows declares (`knownModels()`, M76
 * D76.4). A model classified by the kernel and by a module, or by two modules,
 * is refused naming both, when the units are composed and again when a
 * registry is built: two answers to "may this row be deleted" is one too many,
 * and the order two maps were spread in is no way to choose.
 */

const owners = fromKnownModels(
  (owned) =>
    new Map<string, string>(owned.map(({ owner, declaration }) => [declaration.model, owner])),
);

/** The module that owns a model, or undefined for the kernel's (and for a model nobody declares). */
export function moduleOwnerOf(model: string): string | undefined {
  return owners().get(model);
}

/**
 * `kernel`, then each module's declared value, keyed as the registry keys
 * them. `pick` answers undefined for a model the registry does not list (a
 * model with no export section).
 */
export function governed<V>(
  registry: string,
  kernel: Readonly<Record<string, V>>,
  owned: readonly OwnedModel[],
  pick: (declaration: ModelDeclaration) => V | undefined,
  keyOf: (declaration: ModelDeclaration, value: V) => string = (declaration) => declaration.model,
): Readonly<Record<string, V>> {
  const out: Record<string, V> = { ...kernel };
  const ownerOf = new Map<string, string>(Object.keys(kernel).map((key) => [key, "kernel"]));
  for (const { owner, declaration } of owned) {
    const value = pick(declaration);
    if (value === undefined) continue;
    const key = keyOf(declaration, value);
    const first = ownerOf.get(key);
    if (first !== undefined) {
      throw new Error(
        `"${key}" is classified in ${registry} by "${first}" and by "${owner}". A model has one ` +
          "owner, and the owner classifies it.",
      );
    }
    ownerOf.set(key, owner);
    out[key] = value;
  }
  return out;
}

/**
 * Where the schema and one registry disagree (M72 T72.7): a model classified
 * by nobody, by two owners, or classified and not in the schema. Each names
 * the model and, where there is one, its owner. `schema` and `owned` are
 * parameters so a test can hold a fixture module to the same rule.
 */
export function registryGaps(
  registry: string,
  schema: readonly string[],
  kernel: Readonly<Record<string, unknown>>,
  pick: (declaration: ModelDeclaration) => unknown,
  owned: readonly OwnedModel[] = knownModels(),
): string[] {
  const problems: string[] = [];
  const classifiedBy = new Map<string, string>(Object.keys(kernel).map((key) => [key, "kernel"]));
  const unclassified = new Set<string>();
  for (const { owner, declaration } of owned) {
    const { model } = declaration;
    if (pick(declaration) === undefined) {
      problems.push(`"${model}", owned by "${owner}", is not classified in ${registry}.`);
      unclassified.add(model);
      continue;
    }
    const first = classifiedBy.get(model);
    if (first !== undefined) {
      problems.push(`"${model}" is classified in ${registry} by "${first}" and by "${owner}".`);
      continue;
    }
    classifiedBy.set(model, owner);
  }
  const inSchema = new Set(schema);
  for (const model of schema) {
    // A declaration that leaves it out is named above, with its owner.
    if (!classifiedBy.has(model) && !unclassified.has(model)) {
      problems.push(`"${model}" is in the schema and nobody classifies it in ${registry}.`);
    }
  }
  for (const [model, owner] of classifiedBy) {
    if (!inSchema.has(model)) {
      problems.push(
        `"${model}", owned by "${owner}", is classified in ${registry} and is not in the schema.`,
      );
    }
  }
  return problems;
}
