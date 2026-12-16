import { getFieldType, toRegistryKey, type FieldCopyBehaviour } from "../../fields/index.js";
import type { ResolvedContentField } from "../../../models/content/field.types.js";
import { sharedFieldsOf } from "../shared-fields.js";
import type { CopyScope } from "./scope.js";

/**
 * What a duplicate does with each of an entry's field values (M45 T45.1b).
 *
 * There is no `switch` here on a field type, and that absence is the task. The
 * behaviour is read from the field type's own declaration in the M35 registry,
 * so a type added later carries its answer with it — where the Quark precedent
 * needs a matching private method in the copier, and silently drops the field
 * when nobody writes one.
 *
 * Two layers, resolved in this order:
 *
 *   1. **The field INSTANCE.** A `shared` + `unique` field's value identifies
 *      one thing — a reference code — so a second thing cannot carry it. That
 *      is a property of how the author configured this field, not of its type,
 *      and it is the reason `regenerate` exists in the vocabulary.
 *   2. **The field TYPE**, from the registry.
 *
 * The copy SCOPE then gates the behaviours rather than the types: excluding
 * attachments turns off every `share` field, excluding references turns off
 * every `reference` field. An operator saying "without its gallery" does not
 * have to know which types are media.
 */

/** Look a type's declaration up. Injectable so a test can register one. */
export type FieldTypeLookup = (key: string) => { copyBehaviour: FieldCopyBehaviour } | undefined;

export interface FieldCopyContext {
  scope: CopyScope;
  /**
   * Source entry id → its copy, for `reference` values whose target is being
   * copied in the same operation. Empty on the first pass; filled for the
   * remap pass once every copy exists.
   */
  remap?: ReadonlyMap<string, string>;
  /**
   * Whether the copy is the SAME thing in another language rather than a new
   * one (T45.1c).
   *
   * It decides `regenerate`: a `shared` + `unique` value identifies one thing,
   * so a duplicate must not carry it — and a SISTER must, because the sister is
   * that same thing described in another language and the claim already belongs
   * to its translation group. Derived from whether the copy joins the source's
   * group, never passed by a caller who might get it wrong.
   */
  keepsIdentity?: boolean;
  /** Test seam. Defaults to the real registry. */
  lookup?: FieldTypeLookup;
}

const defaultLookup: FieldTypeLookup = (key) => getFieldType(key);

/**
 * The effective behaviour for one field: its instance override, else its type's
 * declaration.
 *
 * A field whose type is not in the registry is treated as `value`. That is the
 * one permissive answer in this file and it is deliberate: an unregistered type
 * is a definition the M35 migration has not reached, its value is opaque, and
 * carrying an opaque value is the same thing every write path already does with
 * it. A NEW type cannot take this path — `defineFieldType` refuses one without
 * a declaration.
 */
export function behaviourOf(
  field: ResolvedContentField,
  regenerate: ReadonlySet<string>,
  lookup: FieldTypeLookup = defaultLookup,
): FieldCopyBehaviour {
  if (regenerate.has(field.key)) return "regenerate";
  return lookup(toRegistryKey(field.type, "content"))?.copyBehaviour ?? "value";
}

/** Whether the scope lets a value of this behaviour travel. */
function permitted(behaviour: FieldCopyBehaviour, scope: CopyScope): boolean {
  switch (behaviour) {
    case "value":
      return scope.fields;
    case "share":
      return scope.attachments;
    case "reference":
      return scope.references;
    case "regenerate":
    case "skip":
      return false;
  }
}

/**
 * Re-point a `reference` value at the copy of its target, where there is one.
 *
 * Handles both stored shapes — a bare id and a list of ids — because a
 * `reference` field is single and a `taxonomy` field is a list, and both
 * declare the same behaviour. A target NOT being copied keeps its id, which is
 * the ordinary case and the documented one.
 */
function repoint(raw: unknown, remap: ReadonlyMap<string, string>): unknown {
  if (typeof raw === "string") return remap.get(raw) ?? raw;
  if (Array.isArray(raw)) return raw.map((item) => repoint(item, remap));
  return raw;
}

/**
 * The `data` a copy starts with.
 *
 * Fields the scope excludes are REMOVED rather than nulled: an absent key reads
 * as unset everywhere, and an explicit `null` on a media field would make the
 * attachment mirror reconcile a value that is not one.
 */
export function copyEntryData(
  fields: readonly ResolvedContentField[],
  source: Readonly<Record<string, unknown>>,
  context: FieldCopyContext,
): Record<string, unknown> {
  const lookup = context.lookup ?? defaultLookup;
  const remap = context.remap ?? new Map<string, string>();
  const regenerate = context.keepsIdentity
    ? new Set<string>()
    : new Set(
        sharedFieldsOf([...fields])
          .filter((shared) => shared.unique)
          .map((shared) => shared.key),
      );

  const out: Record<string, unknown> = {};
  for (const field of fields) {
    if (!(field.key in source)) continue;
    const behaviour = behaviourOf(field, regenerate, lookup);
    if (!permitted(behaviour, context.scope)) continue;
    out[field.key] =
      behaviour === "reference" ? repoint(source[field.key], remap) : source[field.key];
  }

  // A key the content type no longer declares is still stored, and a copy that
  // dropped it would quietly discard data the source still holds. Carried only
  // when the scope keeps ordinary values, because that is what it is.
  if (context.scope.fields) {
    const declared = new Set(fields.map((f) => f.key));
    for (const [key, value] of Object.entries(source)) {
      if (!declared.has(key)) out[key] = value;
    }
  }
  return out;
}

/**
 * Re-point every `reference` value in an already-copied `data`.
 *
 * The second pass. The first pass runs while the copies are being written, so a
 * reference to a sibling copied LATER cannot resolve yet; this runs once the
 * whole set exists and every id is known. Returns null when nothing changed, so
 * a caller can skip the write.
 */
export function remapReferences(
  fields: readonly ResolvedContentField[],
  data: Readonly<Record<string, unknown>>,
  remap: ReadonlyMap<string, string>,
  lookup: FieldTypeLookup = defaultLookup,
): Record<string, unknown> | null {
  let changed = false;
  const out: Record<string, unknown> = { ...data };
  for (const field of fields) {
    if (!(field.key in out)) continue;
    if (behaviourOf(field, new Set(), lookup) !== "reference") continue;
    const next = repoint(out[field.key], remap);
    if (JSON.stringify(next) !== JSON.stringify(out[field.key])) {
      out[field.key] = next;
      changed = true;
    }
  }
  return changed ? out : null;
}
