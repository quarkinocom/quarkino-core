import { NothingComposedError } from "../../modules/composed.js";
import { installedFeatures, knownFeatures } from "./installed.js";
import type { FeatureDefinition } from "./types.js";
import {
  assertAcyclic,
  assertKnownDependencies,
  indexUniquely,
} from "../../lib/registry/dependency-graph.js";

// A feature is a co-located `*.features.ts` entry, declared by its unit
// (`src/modules/<id>/unit.ts`). Which of them EXIST depends on the modules
// (M70 T70.6): the lookups below answer from `installedFeatures()`, the
// kernel's and each enabled module's. The kernel keeps no list of them (M76
// D76.4): where nothing is composed a lookup is refused by name, and "every
// feature there is an answer for" is read from the units the composition
// knows.

/**
 * Builds the keyed registry, enforcing three load-time guards so a mistake fails
 * at boot, not at request time: no duplicate keys, every `dependsOn` references a
 * known feature, and the dependency graph is acyclic (a cycle would make the
 * enable/disable integrity checks non-terminating). The guards are shared with
 * the module registry (`lib/registry/dependency-graph.ts`, M70 T70.2).
 */
function buildRegistry(features: FeatureDefinition[]): Map<string, FeatureDefinition> {
  const map = indexUniquely(
    features,
    (def) => def.key,
    (key) => new Error(`Duplicate feature key registered: "${key}"`),
  );
  assertKnownDependencies(
    map,
    (key, dep) => new Error(`Feature "${key}" depends on an unknown feature: "${dep}"`),
  );
  assertAcyclic(map, (path) => new Error(`Feature dependency cycle detected: ${path.join(" → ")}`));
  return map;
}

/** One registry per installed list, built (and checked) once. */
const byInstalled = new WeakMap<readonly FeatureDefinition[], Map<string, FeatureDefinition>>();

/** The registry of a list of features, built and checked the first time it is met. */
function registryOf(installed: readonly FeatureDefinition[]): Map<string, FeatureDefinition> {
  let registry = byInstalled.get(installed);
  if (!registry) {
    // The same guards: a module's feature depending on one its module cannot
    // rely on is refused when the module registry is built (T70.2), so an
    // installed set is always closed; this would say so if it were not.
    registry = buildRegistry([...installed]);
    byInstalled.set(installed, registry);
  }
  return registry;
}

/** The registry of the features installed where this runs (`installedFeatures`). */
function active(): Map<string, FeatureDefinition> {
  const installed = installedFeatures();
  if (!installed) throw new NothingComposedError("features");
  return registryOf(installed);
}

/** Every feature the units the composition knows declare, enabled or not. */
function known(): Map<string, FeatureDefinition> {
  const every = knownFeatures();
  if (!every) throw new NothingComposedError("features");
  return registryOf(every);
}

/** Every feature there is an answer for, installed or not, in composition order. */
export function everyFeature(): FeatureDefinition[] {
  return [...known().values()];
}

/** Every installed feature, in registration order. */
export function allFeatures(): FeatureDefinition[] {
  return [...active().values()];
}

/**
 * Every feature key there is an answer for: those of every unit the
 * composition knows, a module's from outside the core included. A key here
 * that is not installed belongs to a module that is off, and reads as off.
 */
export function knownFeatureKeys(): string[] {
  return [...known().keys()];
}

export function getFeature(key: string): FeatureDefinition | undefined {
  return active().get(key);
}

export function hasFeature(key: string): boolean {
  return active().has(key);
}

export function isCoreFeature(key: string): boolean {
  return active().get(key)?.core === true;
}

/** The direct dependency keys a feature declares. */
export function dependenciesOf(key: string): string[] {
  return [...(active().get(key)?.dependsOn ?? [])];
}

/**
 * Every feature that (transitively) depends on `key` — the set that must stay
 * enabled for `key` to be disable-able. Used by the toggle integrity check.
 */
export function dependentsOf(key: string): string[] {
  const registry = active();
  const out = new Set<string>();
  const stack = [key];
  while (stack.length) {
    const current = stack.pop()!;
    for (const def of registry.values()) {
      if ((def.dependsOn ?? []).includes(current) && !out.has(def.key)) {
        out.add(def.key);
        stack.push(def.key);
      }
    }
  }
  return [...out];
}

/**
 * The longest dependency chain below a feature (leaves = 0). Enables are applied
 * in ascending depth (dependencies first), disables in descending depth
 * (dependents first) — so an interdependent batch never violates the graph.
 */
export function dependencyDepth(key: string): number {
  const deps = active().get(key)?.dependsOn ?? [];
  return deps.length === 0 ? 0 : 1 + Math.max(...deps.map((d) => dependencyDepth(d)));
}

/** The default on/off map of the installed features (the fallback when no flag row exists). */
export function defaultFeatureStates(): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const def of active().values()) out[def.key] = def.core ? true : def.defaultEnabled;
  return out;
}

/** Test seam — build a registry from arbitrary defs to assert the guards. */
export { buildRegistry as buildFeatureRegistryForTests };
