/**
 * What every extension point says about itself (M76 T76.7), whatever its kind:
 * how far a module may rely on it, since when, and which test holds the core
 * to it. A slot, a domain event, a filter point, a strategy slot and a
 * decoratable call each carry these fields, and `extensionPointCatalogue`
 * reads them into one list (`docs/extension-points.md`, `.json`).
 *
 * The three levels are Node's stability index, less "legacy":
 *
 * - `experimental`: no promise. It may change or go in a minor, with an
 *   upgrade note (D-005 §1). What a point is until it says otherwise.
 * - `stable`: covered by the version. It is removed only in a major, and only
 *   after it has been `deprecated` for the window D74.10 sets.
 * - `deprecated`: still works. A contribution to it is counted, reported once
 *   per boot, and handed to its `replacement` where it names one.
 */
export type Stability = "experimental" | "stable" | "deprecated";

export type PointKind = "slot" | "event" | "filter" | "strategy" | "decoratable";

export interface PointLifecycle {
  /** `experimental` where it is not said. */
  readonly stability?: Stability;
  /** The version that deprecated it; said exactly when it is deprecated. */
  readonly deprecatedIn?: string;
  /**
   * The point of the same kind that takes its contributions. Naming one is the
   * owner's word that an entry written for this point is valid at that one;
   * where it is not, the owner names none and says what to do in the upgrade
   * note.
   */
  readonly replacement?: string;
  /**
   * The test that fails when the core stops calling the point, by path from
   * the repository's root. It names the point's id. The catalogue's generator
   * refuses a first-party point without one.
   */
  readonly contractTest?: string;
}

/** One row of the catalogue. */
export interface ExtensionPointInfo {
  /** `<owner>.<point>`. */
  readonly id: string;
  readonly kind: PointKind;
  /** The unit that declares it. */
  readonly owner: string;
  readonly stability: Stability;
  readonly since: string;
  readonly deprecatedIn?: string;
  readonly replacement?: string;
  readonly contractTest?: string;
}

const VERSION = /^\d+\.\d+\.\d+$/;
const STABILITIES: readonly Stability[] = ["experimental", "stable", "deprecated"];

export const stabilityOf = (point: PointLifecycle): Stability => point.stability ?? "experimental";

/** Holds a point's lifecycle fields to each other; every kind's `assert*` calls it. */
export function assertLifecycle(name: string, point: PointLifecycle): void {
  if (point.stability !== undefined && !STABILITIES.includes(point.stability)) {
    throw new Error(`${name}: its stability is one of ${STABILITIES.join(", ")}.`);
  }
  const deprecated = stabilityOf(point) === "deprecated";
  if (deprecated && (typeof point.deprecatedIn !== "string" || !VERSION.test(point.deprecatedIn))) {
    throw new Error(`${name} is deprecated, and must say in which version: \`deprecatedIn\`.`);
  }
  if (!deprecated && point.deprecatedIn !== undefined) {
    throw new Error(`${name} names \`deprecatedIn\` and is not marked deprecated.`);
  }
  if (!deprecated && point.replacement !== undefined) {
    throw new Error(`${name} names a replacement and is not marked deprecated.`);
  }
  if (point.replacement !== undefined && point.replacement.trim() === "") {
    throw new Error(`${name} names an empty replacement.`);
  }
  if (point.contractTest !== undefined && !/^test\/[\w./-]+\.test\.ts$/.test(point.contractTest)) {
    throw new Error(`${name}: \`contractTest\` is the path of a test file under test/.`);
  }
}

/**
 * Holds the replacements among the points of one kind composed together: each
 * names a point that is there, that is not the point itself, and that is not
 * deprecated in turn, so a contribution is routed once and never in a circle.
 */
export function assertReplacements<P extends PointLifecycle>(
  kind: string,
  points: readonly P[],
  idOf: (point: P) => string,
): void {
  const byId = new Map(points.map((point) => [idOf(point), point]));
  for (const point of points) {
    if (point.replacement === undefined) continue;
    const id = idOf(point);
    const target = byId.get(point.replacement);
    if (point.replacement === id || target === undefined) {
      throw new Error(
        `The ${kind} "${id}" names the replacement "${point.replacement}", which is not ` +
          `another ${kind} composed here.`,
      );
    }
    if (stabilityOf(target) === "deprecated") {
      throw new Error(
        `The ${kind} "${id}" names the replacement "${point.replacement}", which is deprecated ` +
          "itself. Name the point that stays.",
      );
    }
  }
}

/** Where a contribution naming `id` goes: its replacement, where the point is deprecated to one. */
export function routeOf<P extends PointLifecycle>(
  points: readonly P[],
  idOf: (point: P) => string,
): (id: string) => string {
  const routed = new Map<string, string>();
  for (const point of points) {
    if (stabilityOf(point) === "deprecated" && point.replacement !== undefined) {
      routed.set(idOf(point), point.replacement);
    }
  }
  return (id) => routed.get(id) ?? id;
}
