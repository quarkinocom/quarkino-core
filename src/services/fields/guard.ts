import { ValidationError } from "../../utils/app-error.js";
import { toRegistryKey } from "./legacy.js";
import { getFieldType, surfaceAccepts } from "./registry.js";
import type { FieldSurface, FieldTypeDefinition } from "./types.js";

/**
 * A surface may only declare a type it accepts (M35 T35.1d).
 *
 * Enforced when a DEFINITION is written, not when a value is rendered. By
 * render time the definition is already stored, and the operator who saved it
 * has gone — so a check there refuses a page rather than an edit, and leaves a
 * row nobody can use behind.
 *
 * This is what makes a shared vocabulary safe. The four enums provided the
 * separation physically: a form literally could not name `REFERENCE`, because
 * `FormFieldType` had no such value. One vocabulary removes that, and the
 * allow-list has to put it back deliberately.
 *
 * ## It is also where a RETIRED type is refused (M58 T58.1)
 *
 * For the reason above, one level up: this is the one function every surface
 * reaches when a definition is written, so a deprecation checked here is
 * checked on all five. A per-surface check would be five places to forget, and
 * the fifth would be the one somebody adds next year.
 *
 * ## Today it is the second gate; after T35.1e it is the only one
 *
 * The request schemas still pin `type` to their own enum, so an HTTP caller
 * sending `REFERENCE` to a form gets a 400 from AJV before reaching this. That
 * is not a reason to postpone it — it is the reason to write it FIRST. When the
 * migration retires the enums the schemas widen to registry keys, and on that
 * day the allow-list becomes the only thing standing between a public form and
 * an album field. A guard added at the same moment as the hole it covers is a
 * guard nobody has ever seen work.
 */
export function assertSurfaceAllows(
  surface: FieldSurface,
  storedType: string,
  field = "type",
  /**
   * Test seam — how a key becomes a definition. Production always uses the real
   * registry; a test supplies one holding a deprecated type, because nothing in
   * the shipped registry is deprecated yet and a mechanism whose only evidence
   * is that it compiles is not evidence. Same device as
   * `buildRegistryForTests`.
   */
  lookup: (key: string) => FieldTypeDefinition | undefined = getFieldType,
): void {
  const key = toRegistryKey(storedType, surface);
  const definition = lookup(key);

  if (!definition) {
    throw new ValidationError(
      { [field]: "field.unknown_type" },
      { messageKey: "field.unknown_type", params: { type: storedType } },
    );
  }

  if (!surfaceAccepts(surface, key)) {
    // Both halves named, because either alone leaves somebody guessing: the
    // type without the surface reads as "this type is broken", and the surface
    // without the type as "this screen is broken".
    throw new ValidationError(
      { [field]: "field.not_on_surface" },
      { messageKey: "field.not_on_surface", params: { type: key, surface } },
    );
  }

  // Last, and the order matters: an unknown type and a retired one are
  // different answers, and a caller who typed a key that does not exist should
  // be told that rather than shown a retirement notice for something else.
  if (definition.deprecated) {
    const { reason, replacedBy } = definition.deprecated;
    // The replacement is named when there is one and the reason carries the
    // rest. Two message keys rather than one with an empty parameter: "use
    // instead: " followed by nothing is the sentence this avoids.
    throw new ValidationError(
      { [field]: replacedBy ? "field.type_deprecated_use" : "field.type_deprecated" },
      replacedBy
        ? {
            messageKey: "field.type_deprecated_use",
            params: { type: key, reason, replacement: replacedBy },
          }
        : { messageKey: "field.type_deprecated", params: { type: key, reason } },
    );
  }
}
