import { composedMap } from "../../modules/composed.js";
import type { TranslatableField } from "../../i18n/translatable.js";
import type {
  FieldSurface,
  RowSurface,
  SourceRow,
  TranslatableDefinition,
} from "./translatable-define.js";

/**
 * The translatable types composed where this runs (M28 T28.9, M76 T76.2 #1318):
 * the bridge from a translation store `entityType` to its fields and, where the
 * unified admin surface offers it, to its backing rows — which capability
 * guards it, how to load one row or all of them, and how to read the SOURCE of
 * a `json-labels` field.
 *
 * DEFAULT-DENY, as the table it replaces was: a type nobody composed is
 * rejected, never opened. Each owner contributes its types (`translatables`);
 * the kernel lists none of the modules', and a type whose module is off is not
 * here at all. Read where something is composed: `buildApp` and `startWorker`
 * install theirs, and a script or a test composes first (M76 D76.4).
 */

export type { FieldSurface, RowSurface, SourceRow, TranslatableDefinition };

const REGISTRY = composedMap<TranslatableDefinition>("translatables", (entries) => {
  const map = new Map<string, TranslatableDefinition>();
  for (const entry of entries) map.set(entry.type, entry);
  return map;
});

/** The fields of a composed type (empty if nothing composed declares it). */
export function translatableFields(entityType: string): readonly TranslatableField[] {
  return REGISTRY.get(entityType)?.fields ?? [];
}

/** The spec for one `(entityType, field)` pair, or undefined if not composed. */
export function translatableField(
  entityType: string,
  field: string,
): TranslatableField | undefined {
  return translatableFields(entityType).find((f) => f.field === field);
}

/** Whether a `(entityType, field)` pair is a composed translatable field. */
export function isTranslatable(entityType: string, field: string): boolean {
  return translatableField(entityType, field) !== undefined;
}

/**
 * How the unified surface opens a type — field by field, or as rows — or
 * undefined where it does not: nothing composed declares the type, or its
 * owner translates it only through its own service.
 */
export function translatableSurface(entityType: string): FieldSurface | RowSurface | undefined {
  return REGISTRY.get(entityType)?.surface;
}

/**
 * The rows of a type translated field by field, or undefined. Only a type with
 * fields AND a field surface, so a half-declared one can never be written
 * through the unified surface.
 */
export function entitySource(entityType: string): FieldSurface | undefined {
  const definition = REGISTRY.get(entityType);
  if (!definition || definition.fields.length === 0) return undefined;
  return definition.surface?.kind === "fields" ? definition.surface : undefined;
}

/** Every composed type the unified surface opens, whichever way, with how it opens it. */
export function surfacedTypes(): {
  type: string;
  surface: FieldSurface | RowSurface;
  fields: readonly TranslatableField[];
}[] {
  return [...REGISTRY.values()].flatMap(({ type, surface, fields }) =>
    surface ? [{ type, surface, fields }] : [],
  );
}

/** Every type coverage reporting aggregates over: those the surface opens field by field. */
export function entityCoverageTypes(): string[] {
  return REGISTRY.values()
    .filter((definition) => entitySource(definition.type) !== undefined)
    .map((definition) => definition.type);
}

/**
 * A `json-labels` field's SOURCE as a `value → label` map, as its owner reads
 * it. Returns `{}` for a type or a shape its owner does not map, so an
 * unmapped shape degrades to no options.
 */
export function sourceLabelMap(
  entityType: string,
  row: SourceRow,
  field: string,
): Record<string, string> {
  return entitySource(entityType)?.labels?.(row, field) ?? {};
}

/** Every composed type translated as whole rows (an entry's sisterhood), with its surface. */
export function rowTranslatedTypes(): { type: string; surface: RowSurface }[] {
  return REGISTRY.values().flatMap((definition) =>
    definition.surface?.kind === "rows"
      ? [{ type: definition.type, surface: definition.surface }]
      : [],
  );
}
