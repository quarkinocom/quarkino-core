import {
  assertAcyclic,
  assertKnownDependencies,
  dependencyOrder,
  indexUniquely,
} from "../../lib/registry/dependency-graph.js";
import type { CompositionUnit } from "../../modules/types.js";
import type { ReferenceDataDefinition } from "./define.js";

/**
 * The reference data a set of units contributes (M71 T71.2), validated as one
 * set: the kernel's, and each module's `contributes.referenceData`.
 *
 * Built by `buildModuleRegistry` for every composition, so a mistake fails
 * when the manifests load, never halfway through an upgrade:
 *
 * - a definition whose `owner` is not the unit contributing it;
 * - a key contributed twice;
 * - a dependency on a definition that does not exist;
 * - a dependency on a definition of a unit the owner does not depend on (the
 *   kernel's may depend only on the kernel's), which would break the moment
 *   that module is disabled;
 * - a cycle, named with its path.
 */

export interface ReferenceRegistry {
  /** Every definition, each after the ones it depends on. */
  readonly definitions: readonly ReferenceDataDefinition[];
  get(key: string): ReferenceDataDefinition | undefined;
}

/** The unit ids a unit's definitions may depend on: itself, the kernel, its module dependencies. */
function reachableUnits(
  unit: CompositionUnit,
  byId: ReadonlyMap<string, CompositionUnit>,
): Set<string> {
  const out = new Set<string>([unit.id, "kernel"]);
  const stack = [unit.id];
  while (stack.length > 0) {
    for (const dep of byId.get(stack.pop()!)?.dependsOn ?? []) {
      if (!out.has(dep)) {
        out.add(dep);
        stack.push(dep);
      }
    }
  }
  return out;
}

export function buildReferenceRegistry(units: readonly CompositionUnit[]): ReferenceRegistry {
  const unitById = new Map(units.map((unit) => [unit.id, unit] as const));
  const contributed: ReferenceDataDefinition[] = [];
  for (const unit of units) {
    for (const definition of unit.contributes.referenceData ?? []) {
      if (definition.owner !== unit.id) {
        throw new Error(
          `Reference data "${definition.key}" names "${definition.owner}" as its owner and is ` +
            `contributed by "${unit.id}".`,
        );
      }
      contributed.push(definition);
    }
  }

  const byKey = indexUniquely(
    contributed,
    (definition) => definition.key,
    (key, first, second) =>
      new Error(
        `Reference data "${key}" is contributed twice: by "${first.owner}" and by "${second.owner}".`,
      ),
  );
  assertKnownDependencies(
    byKey,
    (key, dependency) =>
      new Error(`Reference data "${key}" depends on an unknown definition: "${dependency}"`),
  );
  for (const definition of byKey.values()) {
    const mayUse = reachableUnits(unitById.get(definition.owner)!, unitById);
    for (const dependency of definition.dependsOn) {
      const owner = byKey.get(dependency)!.owner;
      if (!mayUse.has(owner)) {
        throw new Error(
          `Reference data "${definition.key}" of "${definition.owner}" depends on ` +
            `"${dependency}", which "${owner}" owns and "${definition.owner}" does not depend on.`,
        );
      }
    }
  }
  assertAcyclic(byKey, (path) => new Error(`Reference data dependency cycle: ${path.join(" → ")}`));

  const definitions = Object.freeze(dependencyOrder(byKey).map((key) => byKey.get(key)!));
  return Object.freeze({ definitions, get: (key: string) => byKey.get(key) });
}
