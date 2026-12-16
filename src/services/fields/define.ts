import {
  EMPTY_POLICIES,
  FIELD_COPY_BEHAVIOURS,
  FIELD_TRANSLATABILITY,
  FIELD_KINDS,
  FIELD_RESOLVERS,
  OPEN_FIELD_SURFACES,
  STRICTNESS,
  type FieldTypeDefinition,
} from "./types.js";

/**
 * Validates and freezes one field type (M35 T35.1b).
 *
 * The house pattern — `defineDashboardWidget`, `defineNotificationEvent`,
 * `definePreference`, `defineAdminSearchProvider` all do this, and Quark's
 * `ComponentTypeAbstract` arrived at the same shape independently. A developer
 * mistake surfaces at module load, never when an operator saves a form.
 *
 * What is checked here is what would otherwise fail SILENTLY: a type with no
 * validation accepts everything, and a type with no `valueSchema` can be
 * validated but not described — so the metadata contract would serve a field
 * nobody can render.
 */

/** Lower snake_case, single segment: `text`, `multiselect`, `richtext`. */
const KEY_PATTERN = /^[a-z][a-z0-9_]*$/;

export function defineFieldType(def: FieldTypeDefinition): FieldTypeDefinition {
  if (!KEY_PATTERN.test(def.key)) {
    throw new Error(`Field type key must be lower snake_case: "${def.key}"`);
  }
  if (!def.label.trim()) {
    throw new Error(`Field type "${def.key}" needs a label.`);
  }
  if (!FIELD_KINDS.includes(def.kind)) {
    throw new Error(`Field type "${def.key}" declares an unknown kind: "${def.kind}"`);
  }
  if (!STRICTNESS.includes(def.strictness)) {
    throw new Error(`Field type "${def.key}" declares an unknown strictness: "${def.strictness}"`);
  }
  if (!EMPTY_POLICIES.includes(def.onEmpty)) {
    throw new Error(`Field type "${def.key}" declares an unknown onEmpty: "${def.onEmpty}"`);
  }
  if (!FIELD_COPY_BEHAVIOURS.includes(def.copyBehaviour)) {
    // M45 T45.1b AC1. The precedent's copier drops an undeclared feature
    // silently from every duplicate; this is the boot that makes that
    // impossible. An undeclared type is not defaulted to "value" on purpose —
    // a default here would be the silent drop wearing a different name.
    throw new Error(
      `Field type "${def.key}" declares no copyBehaviour — a duplicate would have to guess what ` +
        `to do with its value, and guessing is how a copy quietly loses a field.`,
    );
  }
  if (!FIELD_TRANSLATABILITY.includes(def.translatability)) {
    // M45 T45.2b AC1, and the one guard here with a security consequence: a
    // type with no declared translatability would have to be GUESSED at by the
    // translation job, and the guess that fails open sends a field somebody
    // meant to keep inside the system.
    throw new Error(
      `Field type "${def.key}" declares no translatability — a translation job would have to ` +
        `guess whether its value may leave the system, and the guess that fails open is a leak.`,
    );
  }
  if (typeof def.validate !== "function") {
    // The one that matters most: a type with no validation is a type that
    // accepts anything, and it would pass every other check here.
    throw new Error(`Field type "${def.key}" declares no validate().`);
  }
  for (const surface of def.surfaces ?? []) {
    // A type offered where its field's type is an enum could be chosen and
    // never stored: the write would fail in the database, not here.
    if (!OPEN_FIELD_SURFACES.includes(surface)) {
      throw new Error(
        `Field type "${def.key}" is offered on "${surface}", which stores its field's type as ` +
          `an enum of the kernel's types. A type may be offered on: ${OPEN_FIELD_SURFACES.join(", ")}.`,
      );
    }
  }
  if (!def.valueSchema || Object.keys(def.valueSchema).length === 0) {
    throw new Error(
      `Field type "${def.key}" declares no valueSchema — it could be validated but not described, ` +
        `so the metadata contract would serve a field nothing can render.`,
    );
  }
  for (const resolver of def.needs ?? []) {
    if (!FIELD_RESOLVERS.includes(resolver)) {
      throw new Error(`Field type "${def.key}" needs an unknown resolver: "${resolver}"`);
    }
  }
  if (def.controls) {
    if (def.controls.length === 0) {
      throw new Error(
        `Field type "${def.key}" declares an empty controls list — omit it rather than implying ` +
          `there is a choice.`,
      );
    }
    if (new Set(def.controls).size !== def.controls.length) {
      throw new Error(`Field type "${def.key}" lists a control twice.`);
    }
  }
  return Object.freeze(def);
}
