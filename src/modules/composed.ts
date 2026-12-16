import { AsyncLocalStorage } from "node:async_hooks";
import { currentRequestComposition } from "../lib/request-context.js";
import type { FeatureDefinition } from "../services/features/types.js";
import type { Owned } from "./compose-registry.js";
import type { SlotName } from "./contributions.js";

/**
 * The registries composed where this code runs (M72 T72.1).
 *
 * Asked per app, not per process, for the reason features are (M70 T70.6): one
 * process can hold several apps with different modules. A request carries its
 * app's composition (`buildApp`'s first hook); code outside a request, a
 * worker's job or a timer, reads the process's own, which `buildApp` and
 * `startWorker` install. With nothing composed at all (a script, a unit test
 * calling a service) the answer is `undefined`. A registry that still lists
 * every entry the core has falls back to that list; one whose entries are the
 * modules' has no such list, and refuses (M76 D76.4).
 *
 * This file imports no manifest on purpose. A manifest imports its module's
 * routes and workers, the whole app, and a registry read from a service must
 * not pay that (the lesson of `src/data/reference/apply.ts`).
 */

export interface ComposedSlot<T> {
  /** Each entry with the unit that contributed it, in declaration order. Frozen. */
  readonly owned: readonly Owned<T>[];
  /** The entries alone, in the same order. Frozen, and the same array on every read. */
  readonly entries: readonly T[];
}

export interface Composition {
  slot<T>(slot: SlotName): ComposedSlot<T>;
  /**
   * The features of the units composed, in their order (M70 T70.6): the ones
   * that exist where this composition answers, and none of a module that is
   * off. Carried here since M76 D76.4, so which features exist is installed
   * with the rest of what a process runs, and known with the units it knows.
   */
  readonly features: readonly FeatureDefinition[];
  /**
   * Every unit the process that composed this knows, enabled or not, composed
   * in turn (M76 D76.4): what a registry with no list of its own reads for
   * "every entry the core defines, running here or not". Absent where the two
   * are the same units.
   */
  readonly known?: Composition;
}

let processComposition: Composition | undefined;

/** Install this process's composition, for code outside a request. */
export function installProcessComposition(composition: Composition): void {
  processComposition = composition;
}

const scoped = new AsyncLocalStorage<Composition>();

/**
 * Run `fn` inside a composition that is neither a request's nor the process's:
 * the reference sync's, which mirrors what the modules it syncs contribute
 * (M72 T72.3). Its own scope rather than a request context, so nothing that
 * reads a request (an actor, a history batch) sees one.
 */
export function runInComposition<T>(composition: Composition, fn: () => T): T {
  return scoped.run(composition, fn);
}

/** The composition here: a scoped one, else the answering app's, else the process's, else undefined. */
export function currentComposition(): Composition | undefined {
  // Typed `unknown` in the request context, which is `lib/` and may not name a
  // module type.
  return (
    scoped.getStore() ??
    (currentRequestComposition() as Composition | undefined) ??
    processComposition
  );
}

/**
 * A registry's entries where this runs: the composed slot's, or `all`, every
 * entry the core has, where nothing was composed. The same array on every read
 * of one composition, so a registry can cache what it derives from it.
 */
export function composedEntries<T>(slot: SlotName, all: readonly T[]): readonly T[] {
  return currentComposition()?.slot<T>(slot).entries ?? all;
}

/**
 * `entries` with the core's own entries in the order `all` lists them, and any
 * other (an outside module's) after them in composition order. A registry
 * answers in the core's order, so enabling every module changes no response
 * (T72.2 AC1), whatever order the owners were composed in.
 */
function inCoreOrder<T>(entries: readonly T[], rank: ReadonlyMap<T, number>): readonly T[] {
  const at = (entry: T, index: number) => rank.get(entry) ?? rank.size + index;
  return entries
    .map((entry, index) => ({ entry, order: at(entry, index) }))
    .sort((a, b) => a.order - b.order)
    .map(({ entry }) => entry);
}

/**
 * A registry whose entries are the modules' was read where nothing is
 * composed (M76 D76.4). The kernel does not list what the modules contribute,
 * so there is nothing to answer with: whoever runs the code installs a
 * composition first.
 */
export class NothingComposedError extends Error {
  constructor(readonly slot: SlotName | "features") {
    super(
      `"${slot}" is read where nothing is composed. Its entries are the modules', and the ` +
        "process that reads it installs them: `buildApp` and `startWorker` do; a script or a " +
        "test that builds no app composes them (`firstPartyComposition()`, M76 D76.4).",
    );
    this.name = "NothingComposedError";
  }
}

/**
 * Every entry the core has, as a registry names them: the list itself, or a
 * function returning it (M72 T72.4). A function is read on first use rather
 * than at module load, for a registry whose entries import the services that
 * look them up: a payment gateway reads the payment methods, whose service
 * asks the registry for the gateway. Built at load, that cycle would meet an
 * entry before its module had defined it.
 */
export type CoreEntries<T> = readonly T[] | (() => readonly T[]);

/**
 * What a registry derives from its slot, built once per composition (M72
 * T72.2): `build` runs over every entry the core has at module load, as the
 * registries always did (or on first use, for entries read lazily), and over
 * each composed list the first time a read meets it. The entries arrive in
 * the core's order. `every` is what was built from `all`, whatever is composed
 * where it is read.
 */
export function composedDerived<T, R>(
  slot: SlotName,
  build: (entries: readonly T[]) => R,
): (() => R) & { readonly every: R };
export function composedDerived<T, R>(
  slot: SlotName,
  all: CoreEntries<T>,
  build: (entries: readonly T[]) => R,
): (() => R) & { readonly every: R };
export function composedDerived<T, R>(
  slot: SlotName,
  allOrBuild: CoreEntries<T> | ((entries: readonly T[]) => R),
  maybeBuild?: (entries: readonly T[]) => R,
): (() => R) & { readonly every: R } {
  if (maybeBuild === undefined) {
    return fromCompositionOnly(slot, allOrBuild as (entries: readonly T[]) => R);
  }
  const all = allOrBuild as CoreEntries<T>;
  const build = maybeBuild;
  let core: { all: readonly T[]; every: R; rank: ReadonlyMap<T, number> } | undefined;
  const base = () => {
    if (!core) {
      const list = typeof all === "function" ? all() : all;
      core = {
        all: list,
        every: build(list),
        rank: new Map(list.map((entry, index) => [entry, index] as const)),
      };
    }
    return core;
  };
  // A list given as it is is built now, so a malformed entry fails the import
  // that defines it, as it always did.
  if (typeof all !== "function") base();
  const byComposed = new WeakMap<readonly T[], R>();
  const read = () => {
    const { all: list, every, rank } = base();
    const entries = composedEntries(slot, list);
    if (entries === list) return every;
    let built = byComposed.get(entries);
    if (built === undefined) {
      built = build(inCoreOrder(entries, rank));
      byComposed.set(entries, built);
    }
    return built;
  };
  return Object.defineProperty(read, "every", { get: () => base().every }) as (() => R) & {
    readonly every: R;
  };
}

/**
 * `composedDerived` for a registry with no list of its own (M76 D76.4): built
 * once per composition from the entries composed where it is read, in
 * composition order, and refused where nothing is. Its `every` is built from
 * the units the composition knows, enabled or not, and is refused where
 * nothing is composed as well.
 */
function fromCompositionOnly<T, R>(
  slot: SlotName,
  build: (entries: readonly T[]) => R,
): (() => R) & { readonly every: R } {
  const byComposed = new WeakMap<readonly T[], R>();
  const builtFrom = (composition: Composition) => {
    const entries = composition.slot<T>(slot).entries;
    let built = byComposed.get(entries);
    if (built === undefined) {
      built = build(entries);
      byComposed.set(entries, built);
    }
    return built;
  };
  const composition = () => {
    const here = currentComposition();
    if (!here) throw new NothingComposedError(slot);
    return here;
  };
  const read = () => builtFrom(composition());
  return Object.defineProperty(read, "every", {
    get: () => {
      const here = composition();
      return builtFrom(here.known ?? here);
    },
  }) as (() => R) & { readonly every: R };
}

/** A keyed registry over a slot, as the back-office registries read theirs. */
export interface ComposedMap<T> {
  get(key: string): T | undefined;
  has(key: string): boolean;
  /** Every entry here, in the registry's order. The same array on every read of one composition. */
  values(): readonly T[];
  keys(): readonly string[];
  /**
   * The entry this key names among every entry the core defines (and the test
   * entries), whatever is composed here: for a definition that resolves another
   * when it is itself defined, which must not depend on the modules running.
   * A registry with no list of its own (M76 D76.4) finds it among the units the
   * composition knows, and throws where nothing is composed.
   */
  defined(key: string): T | undefined;
  /**
   * Every entry `defined` answers for, in the registry's order: the units the
   * composition knows, enabled or not, for a registry with no list of its own.
   */
  definedValues(): readonly T[];
  /**
   * Test seam: entries every composition answers with as well, a same key in
   * the entry's place. What the registries' `addTest*` did to their one map.
   */
  addForTests(entries: readonly T[], keyOf: (entry: T) => string): void;
  removeForTests(keys: readonly string[]): void;
}

/**
 * `composedDerived` for the common shape: a `Map` from key to entry, built by
 * the registry's own `buildRegistry` (its guards and their messages kept). A
 * registry that stores what its `define*` resolved rather than the entry
 * itself (the notification events) maps entries of `T` to values of `V`.
 */
export function composedMap<T, V = T>(
  slot: SlotName,
  build: (entries: readonly T[]) => ReadonlyMap<string, V>,
): ComposedMap<V>;
export function composedMap<T, V = T>(
  slot: SlotName,
  all: CoreEntries<T>,
  build: (entries: readonly T[]) => ReadonlyMap<string, V>,
): ComposedMap<V>;
export function composedMap<T, V = T>(
  slot: SlotName,
  allOrBuild: CoreEntries<T> | ((entries: readonly T[]) => ReadonlyMap<string, V>),
  maybeBuild?: (entries: readonly T[]) => ReadonlyMap<string, V>,
): ComposedMap<V> {
  const active =
    maybeBuild === undefined
      ? composedDerived(slot, allOrBuild as (entries: readonly T[]) => ReadonlyMap<string, V>)
      : composedDerived(slot, allOrBuild as CoreEntries<T>, maybeBuild);
  const overlay = new Map<string, V>();
  let version = 0;
  const views = new WeakMap<ReadonlyMap<string, V>, { version: number; map: Map<string, V> }>();
  const withOverlay = (map: ReadonlyMap<string, V>): ReadonlyMap<string, V> => {
    if (overlay.size === 0) return map;
    const cached = views.get(map);
    if (cached?.version === version) return cached.map;
    const merged = new Map(map);
    for (const [key, entry] of overlay) merged.set(key, entry);
    views.set(map, { version, map: merged });
    return merged;
  };
  const current = () => withOverlay(active());
  const lists = new WeakMap<ReadonlyMap<string, V>, { values: V[]; keys: string[] }>();
  const listsOf = (map: ReadonlyMap<string, V>) => {
    let cached = lists.get(map);
    if (!cached) {
      cached = { values: Object.freeze([...map.values()]) as V[], keys: [...map.keys()] };
      lists.set(map, cached);
    }
    return cached;
  };
  return {
    get: (key) => current().get(key),
    has: (key) => current().has(key),
    values: () => listsOf(current()).values,
    keys: () => listsOf(current()).keys,
    defined: (key) => overlay.get(key) ?? active.every.get(key),
    definedValues: () => listsOf(withOverlay(active.every)).values,
    addForTests(entries, keyOf) {
      for (const entry of entries) overlay.set(keyOf(entry), entry);
      version += 1;
    },
    removeForTests(keys) {
      for (const key of keys) overlay.delete(key);
      version += 1;
    },
  };
}
