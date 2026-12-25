import { FILTER_SURFACES, type FilterDefinition, type FilterSurface } from "./types.js";
import { KNOWN_ENTRY_INDEXES } from "./indexes.js";

/**
 * The boot-time guards on a filter declaration (M44 T44.6a, T44.6c).
 *
 * Every check here is a developer mistake, and every one of them fails the
 * PROCESS rather than the request that would have been wrongly served. A
 * filter naming an index that does not exist is a sequential scan waiting for
 * a busy afternoon; a filter with no parameter schema is a value reaching a
 * query builder unvalidated; a filter declaring neither indexed nor unindexed
 * is a filter nobody thought about. None of those should be discoverable only
 * in production.
 */

const KEY_PATTERN = /^[a-z][a-z0-9_]*$/;

export function defineFilter(def: FilterDefinition): FilterDefinition {
  if (!KEY_PATTERN.test(def.key)) {
    throw new Error(`Filter key must be snake_case: "${def.key}"`);
  }
  if (!def.label.trim()) throw new Error(`Filter "${def.key}" needs a label.`);

  if (def.surfaces.length === 0) {
    throw new Error(`Filter "${def.key}" applies to no surface, so nothing can ever use it.`);
  }
  for (const surface of def.surfaces) {
    if (!(FILTER_SURFACES as readonly string[]).includes(surface)) {
      throw new Error(`Filter "${def.key}" names an unknown surface: "${surface}"`);
    }
  }

  if (def.contentTypes !== "*" && def.contentTypes.length === 0) {
    throw new Error(
      `Filter "${def.key}" applies to no content type. Use "*" for every type, or name them — ` +
        "an empty list is a filter that can never match, which is never what anybody meant.",
    );
  }

  // A schema is not optional. The panel builds its control from it and the
  // request boundary validates against it; a filter without one is a value
  // travelling untyped to a query builder.
  if (!def.schema || typeof def.schema !== "object" || Object.keys(def.schema).length === 0) {
    throw new Error(`Filter "${def.key}" needs a parameter schema.`);
  }

  // T44.6c AC4 — no default. `index` is a required field on the type, so the
  // only way to reach here without one is a hand-built object, and this is what
  // catches that.
  const index = def.index as FilterDefinition["index"] | undefined;
  if (!index || (index.kind !== "index" && index.kind !== "unindexed")) {
    throw new Error(
      `Filter "${def.key}" must declare how it is served: an index by name, or "unindexed" with ` +
        "a reason and a row bound. There is no default, because a filter nobody has thought " +
        "about is the one that turns up as a sequential scan.",
    );
  }
  if (index.kind === "index" && !KNOWN_ENTRY_INDEXES.has(index.name)) {
    throw new Error(
      `Filter "${def.key}" names an index that does not exist: "${index.name}". ` +
        `Known indexes: ${[...KNOWN_ENTRY_INDEXES].sort().join(", ")}`,
    );
  }
  if (index.kind === "index" && index.shortValues) {
    const short = index.shortValues;
    if (!short.reason.trim() || !Number.isInteger(short.maxRows) || short.maxRows <= 0) {
      throw new Error(
        `Filter "${def.key}" serves its short values unindexed and must say why, with a ` +
          "positive row bound.",
      );
    }
  }
  if (index.kind === "unindexed") {
    if (!index.reason.trim()) {
      throw new Error(`Filter "${def.key}" is unindexed and must say why.`);
    }
    if (!Number.isInteger(index.maxRows) || index.maxRows <= 0) {
      throw new Error(
        `Filter "${def.key}" is unindexed and needs a positive row bound, so it degrades on a ` +
          "catalogue of a thousand rather than on one of a million.",
      );
    }
  }

  return Object.freeze(def);
}

/** Whether a filter may be used on a surface. */
export function appliesToSurface(def: FilterDefinition, surface: FilterSurface): boolean {
  return def.surfaces.includes(surface);
}

/** Whether a filter may be used against a content type. */
export function appliesToContentType(def: FilterDefinition, typeKey: string): boolean {
  return def.contentTypes === "*" || def.contentTypes.includes(typeKey);
}
