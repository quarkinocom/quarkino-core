/**
 * The three load-time guards every keyed, dependency-declaring registry needs
 * (M70 T70.2): one entry per key, every dependency names a known key, and the
 * dependency graph has no cycle.
 *
 * They were written once for features (`services/features/registry.ts`, M23)
 * and are needed again for modules. One implementation with two callers, so a
 * fix to one cannot miss the other: two copies of a guard are how a repair
 * lands in one and not its twin. Each caller supplies its own wording; the
 * feature messages are unchanged, and tests pin them.
 */

export interface DependencyNode {
  readonly dependsOn?: readonly string[];
}

/**
 * Key the entries, refusing a second entry under a key already taken.
 * `duplicate` builds the error from the key and both entries, so the message
 * can name both.
 */
export function indexUniquely<T>(
  entries: readonly T[],
  keyOf: (entry: T) => string,
  duplicate: (key: string, first: T, second: T) => Error,
): Map<string, T> {
  const map = new Map<string, T>();
  for (const entry of entries) {
    const key = keyOf(entry);
    const first = map.get(key);
    if (first !== undefined) throw duplicate(key, first, entry);
    map.set(key, entry);
  }
  return map;
}

/** Every `dependsOn` names a key in the map. */
export function assertKnownDependencies<T extends DependencyNode>(
  map: ReadonlyMap<string, T>,
  unknown: (key: string, dependency: string) => Error,
): void {
  for (const [key, node] of map) {
    for (const dependency of node.dependsOn ?? []) {
      if (!map.has(dependency)) throw unknown(key, dependency);
    }
  }
}

/**
 * Depth-first cycle detection over the `dependsOn` edges. `cycle` receives the
 * path, closing node included (`["a", "b", "a"]`), so the message can print
 * `a → b → a`.
 */
export function assertAcyclic<T extends DependencyNode>(
  map: ReadonlyMap<string, T>,
  cycle: (path: string[]) => Error,
): void {
  const WHITE = 0,
    GREY = 1,
    BLACK = 2;
  const color = new Map<string, number>([...map.keys()].map((k) => [k, WHITE]));
  const visit = (key: string, path: string[]): void => {
    color.set(key, GREY);
    for (const dep of map.get(key)?.dependsOn ?? []) {
      const c = color.get(dep);
      if (c === GREY) throw cycle([...path, key, dep]);
      if (c === WHITE) visit(dep, [...path, key]);
    }
    color.set(key, BLACK);
  };
  for (const key of map.keys()) if (color.get(key) === WHITE) visit(key, []);
}

/**
 * The keys in dependency order: each after everything it depends on, ties in
 * the order given. Call it on a graph `assertAcyclic` has passed.
 */
export function dependencyOrder<T extends DependencyNode>(map: ReadonlyMap<string, T>): string[] {
  const out: string[] = [];
  const placed = new Set<string>();
  const place = (key: string): void => {
    if (placed.has(key)) return;
    placed.add(key);
    for (const dep of map.get(key)?.dependsOn ?? []) place(dep);
    out.push(key);
  };
  for (const key of map.keys()) place(key);
  return out;
}
