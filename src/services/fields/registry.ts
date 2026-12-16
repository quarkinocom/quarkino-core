import { composedMap } from "../../modules/composed.js";
import { SURFACE_TYPES } from "./surfaces.js";
import { ALL_FIELD_TYPES } from "./types/index.js";
import { FIELD_SURFACES, type FieldSurface, type FieldTypeDefinition } from "./types.js";

/**
 * The field-type registry (M35 T35.1b).
 *
 * One vocabulary, built from explicit imports the way every other registry here
 * is built — no filesystem scan, so the set is deterministic and a type cannot
 * appear because of an import order nobody controls.
 *
 * Two guards, and both catch a failure that would otherwise be silent:
 *
 * 1. **Two types with one key.** The second would win, invisibly, and which one
 *    that is would depend on import order. The message names both contributors
 *    because "duplicate key" without them sends somebody grepping.
 * 2. **A surface allowing a type that does not exist.** An allow-list is only a
 *    guard while every name in it resolves; a typo turns into a type nobody can
 *    use and nobody can find, because the definition it refers to was never
 *    written.
 */

/**
 * Every type the core has, contributed by explicit import (see `types/index.ts`),
 * and what answers where nothing was composed. The kernel contributes all of
 * them (M72 T72.3); a module may add one for a surface that stores a field's
 * type as text, and it is offered there while the module runs.
 */
const ALL_DEFINITIONS: readonly FieldTypeDefinition[] = ALL_FIELD_TYPES;

/** Which module each key came from, for the duplicate message. */
export interface RegistrySource {
  definition: FieldTypeDefinition;
  from: string;
}

export function buildRegistry(
  definitions: readonly FieldTypeDefinition[],
  surfaces: Readonly<Record<string, readonly string[]>> = SURFACE_TYPES,
): Map<string, FieldTypeDefinition> {
  const map = new Map<string, FieldTypeDefinition>();
  for (const def of definitions) {
    const existing = map.get(def.key);
    if (existing) {
      throw new Error(
        `Duplicate field type key "${def.key}" — declared as "${existing.label}" and again as ` +
          `"${def.label}". One of them silently wins, and which one depends on import order.`,
      );
    }
    map.set(def.key, def);
  }

  for (const [surface, keys] of Object.entries(surfaces)) {
    for (const key of keys) {
      if (!map.has(key)) {
        throw new Error(
          `Surface "${surface}" allows field type "${key}", which is not registered. An ` +
            `allow-list is only a guard while every name in it resolves.`,
        );
      }
    }
  }

  return map;
}

const REGISTRY = composedMap("fieldTypes", ALL_DEFINITIONS, (definitions) =>
  buildRegistry(definitions),
);

/** Every type composed where this runs, in registration order. */
export function allFieldTypes(): readonly FieldTypeDefinition[] {
  return REGISTRY.values();
}

export function getFieldType(key: string): FieldTypeDefinition | undefined {
  return REGISTRY.get(key);
}

export function hasFieldType(key: string): boolean {
  return REGISTRY.has(key);
}

/**
 * The types one surface may use, resolved to their definitions.
 *
 * Retired types are EXCLUDED by default (M58 T58.1 AC 6), and the default is
 * the load-bearing part. This function's caller is a panel building the menu an
 * author picks from, and the alternative default would offer a type the write
 * path is about to refuse — an option that looks available, is chosen, and
 * produces a validation error the author cannot act on.
 *
 * `includeDeprecated` exists for the callers that are describing the registry
 * rather than offering it: a migration report, an admin diagnostic, or anything
 * answering "what does this instance still have definitions of". Those need the
 * retired ones by name.
 */
export function typesForSurface(
  surface: FieldSurface,
  opts: { includeDeprecated?: boolean } = {},
): FieldTypeDefinition[] {
  return [...SURFACE_TYPES[surface].map((key) => REGISTRY.get(key)), ...contributedFor(surface)]
    .filter((def): def is FieldTypeDefinition => def !== undefined)
    .filter((def) => opts.includeDeprecated === true || !def.deprecated);
}

/** The composed types outside the kernel's placement that offer themselves here. */
function contributedFor(surface: FieldSurface): FieldTypeDefinition[] {
  return REGISTRY.values().filter(
    (def) => def.surfaces?.includes(surface) && !SURFACE_TYPES[surface].includes(def.key),
  );
}

/** Every surface a type may be used on — the allow-list read the other way. */
export function surfacesForType(key: string): FieldSurface[] {
  return FIELD_SURFACES.filter((surface) => surfaceAccepts(surface, key));
}

/**
 * Does this surface accept this type? The kernel's placement (`SURFACE_TYPES`),
 * or a composed type that offers itself there (M72 T72.3).
 */
export function surfaceAccepts(surface: FieldSurface, typeKey: string): boolean {
  if (SURFACE_TYPES[surface].includes(typeKey)) return true;
  return REGISTRY.get(typeKey)?.surfaces?.includes(surface) ?? false;
}

/** Test seam — build a registry from arbitrary definitions to assert the guards. */
export { buildRegistry as buildRegistryForTests };
