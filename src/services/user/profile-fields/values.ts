import { validateFieldValue } from "../../fields/validate.js";
import { fieldErrors, fieldMessage } from "../../fields/render.js";
import { getFieldType, surfaceAccepts } from "../../fields/registry.js";
import {
  findProfileFieldByKey,
  findUserHoldingProfileValue,
  listActiveProfileFields,
  listPlacedProfileFields,
  listUniqueProfileFields,
} from "../../../repositories/user/profile-field.repository.js";
import { liveRoleIdsForUser } from "../../../repositories/authz/role.repository.js";
import { profileKeyOfUniqueViolation } from "./unique-index.js";
import { effectiveFields, type EffectiveProfileField, type ProfileSurface } from "./effective.js";
import { ConflictError, ValidationError } from "../../../utils/app-error.js";
import type { FieldSpec } from "../../fields/types.js";
import type { ProfileFieldDefinition } from "../../../generated/prisma/client.js";

/**
 * Profile values, validated by the registry and nothing else (M35 T34.5a/b).
 *
 * This is where the milestone's central claim is either true or not. Profile
 * fields are the FIFTH surface and the first with no legacy enum and no
 * validator of their own, so if the registry is genuinely shared then this file
 * contains no rule about what a date or an email is — and it does not. Every
 * question about a VALUE is asked by `validateFieldValue`; everything here is
 * about which fields this person is asked, here, and what happens to the answers.
 *
 * ## Undeclared keys pass through; declared ones you were not asked do not
 *
 * `users.metadata` has been a free-form bag since the first migration and both
 * write paths shallow-merge into it. Refusing an unknown key would break every
 * instance already using it. A key that IS declared but is not in this person's
 * effective set is a different matter: it was asked of somebody, just not of
 * them, and accepting it would let a customer answer a question meant for an
 * operator (T34.5b AC2).
 *
 * ## The messages are rendered here
 *
 * Like the four surfaces ported in T35.1e, and for the same reason: the error
 * handler localises a `details.fields` map through one shared `params` bag, so a
 * per-field `{ max: 5 }` cannot survive beside another field's `{ min: 2 }`.
 * Rendering at the edge keeps all five surfaces identical, and threading the
 * request locale in later improves all five at once.
 */

/** A stored definition as a registry spec, obliged as this person is obliged. */
export function toFieldSpec(definition: ProfileFieldDefinition, required: boolean): FieldSpec {
  return {
    key: definition.key,
    label: definition.label,
    type: definition.type,
    required,
    config: (definition.config as Record<string, unknown> | null) ?? {},
    // The profile surface reads what a browser sends, and an unanswered field
    // is `null` rather than an omitted key: `metadata` is shallow-merged, so
    // omitting would leave the previous answer in place and make clearing a
    // field impossible.
    strictness: "coercing",
    onEmpty: "null",
  };
}

export interface ProfileValidationResult {
  /** The merged bag to store — declared values coerced, undeclared untouched. */
  metadata: Record<string, unknown>;
  /** Field key → message. Empty means valid. */
  errors: Record<string, string>;
}

/**
 * Validate a partial update against the fields this person is actually asked.
 *
 * `required` is checked against the MERGED result, not the patch: a PATCH that
 * does not mention a required field is not an attempt to clear it, and refusing
 * it would make every partial update carry every required answer.
 */
export function validateProfileValues(
  declared: readonly ProfileFieldDefinition[],
  effective: readonly EffectiveProfileField[],
  existing: Record<string, unknown>,
  patch: Record<string, unknown>,
): ProfileValidationResult {
  const metadata: Record<string, unknown> = { ...existing, ...patch };
  const errors: Record<string, string> = {};
  const asked = new Set(effective.map((f) => f.definition.key));

  // A question somebody else was asked. Not "unknown" — the message has to
  // distinguish the two, or an operator debugging a form cannot tell a typo
  // from a permission.
  for (const key of Object.keys(patch)) {
    if (declared.some((d) => d.key === key) && !asked.has(key)) {
      errors[key] = "profile_field.not_asked";
      delete metadata[key];
    }
  }

  for (const { definition, required } of effective) {
    const touched = definition.key in patch;
    // A definition whose type the profile surface does not accept here. Two
    // ways to reach it, and one rule for both: a write TO the field is
    // refused, and every other write goes ahead with the stored value left as
    // it is. Refusing the whole save would lock every profile on the instance
    // over one field nobody touched.
    if (!surfaceAccepts("profile", definition.type)) {
      if (!touched) continue;
      // Rendered, like the `fieldErrors` map below it: this refusal is thrown
      // with the generic `validation.failed` banner and no params, so the key's
      // `{type}` and `{surface}` could never bind.
      errors[definition.key] =
        getFieldType(definition.type) === undefined
          ? // The type belongs to a module this instance does not run (M72
            // T72.3): the value is kept, and read, until the module is back.
            fieldMessage({
              messageKey: "field.type_unavailable",
              params: { key: definition.key, type: definition.type },
            })
          : // A kernel type the surface refuses: a row that predates the
            // write guard (T35.1d), or was written straight to the database.
            fieldMessage({
              messageKey: "field.not_on_surface",
              params: { type: definition.type, surface: "profile" },
            });
      continue;
    }
    if (!touched && !required) continue;
    if (errors[definition.key]) continue;

    const outcome = validateFieldValue(toFieldSpec(definition, required), metadata[definition.key]);
    if (!outcome.ok) {
      Object.assign(errors, fieldErrors(definition.key, outcome));
      continue;
    }
    if ("omit" in outcome) delete metadata[definition.key];
    else metadata[definition.key] = outcome.value;
  }

  return { metadata, errors };
}

/** Every unique definition whose new value is already somebody else's. */
export async function assertProfileValuesUnique(
  definitions: readonly ProfileFieldDefinition[],
  metadata: Record<string, unknown>,
  userId?: string,
): Promise<void> {
  for (const definition of definitions) {
    if (!definition.isUnique) continue;
    const value = metadata[definition.key];
    if (typeof value !== "string" || value === "") continue;
    const holder = await findUserHoldingProfileValue(definition.key, value, userId);
    if (holder) {
      throw new ConflictError({
        messageKey: "profile_field.value_taken",
        params: { label: definition.label },
      });
    }
  }
}

/** What this person is asked, on this surface. The read half of T34.5b. */
export async function effectiveProfileFields(
  userId: string,
  surface: ProfileSurface,
): Promise<EffectiveProfileField[]> {
  const [definitions, roleIds] = await Promise.all([
    listActiveProfileFields(),
    liveRoleIdsForUser(userId),
  ]);
  return effectiveFields(definitions, roleIds, surface);
}

/**
 * A person's stored answers as they may read them themselves (F-066): without
 * the fields asked on the operator's form alone (`surfaces` that names places
 * and not `profile`), which hold what operators note about them. One switched
 * off stays theirs to not read. A field asked of a role the person no longer
 * holds is their own answer, and is here.
 */
export async function answersForThePerson(
  metadata: Record<string, unknown> | null,
): Promise<Record<string, unknown> | null> {
  if (!metadata || Object.keys(metadata).length === 0) return metadata;
  const withheld = new Set(
    (await listPlacedProfileFields())
      .filter((field) => !field.surfaces.includes("profile"))
      .map((field) => field.key),
  );
  return Object.fromEntries(Object.entries(metadata).filter(([key]) => !withheld.has(key)));
}

/**
 * The whole write path for a metadata patch: validate, then check uniqueness.
 *
 * Both callers go through this — a person editing their own profile and an
 * operator editing theirs — so there is one answer to "what may be in
 * `metadata`" rather than one per screen. What differs between them is the
 * SURFACE, which is the caller's; the roles are always the SUBJECT's, because
 * the field set describes the person being edited, not the person editing.
 */
export async function resolveProfileMetadata(
  existing: Record<string, unknown>,
  patch: Record<string, unknown>,
  userId: string,
  surface: ProfileSurface,
): Promise<Record<string, unknown>> {
  const [declared, roleIds] = await Promise.all([
    listActiveProfileFields(),
    liveRoleIdsForUser(userId),
  ]);
  // Every unique field, active or not: a deactivated one keeps its index (F-290).
  const uniques = await listUniqueProfileFields();
  if (declared.length === 0) {
    const merged = { ...existing, ...patch };
    await assertProfileValuesUnique(uniques, merged, userId);
    return merged;
  }

  const effective = effectiveFields(declared, roleIds, surface);
  const { metadata, errors } = validateProfileValues(declared, effective, existing, patch);
  if (Object.keys(errors).length > 0) {
    throw new ValidationError(errors, { messageKey: "validation.failed" });
  }
  await assertProfileValuesUnique(uniques, metadata, userId);
  return metadata;
}

/**
 * The refusal for a write that lost at a unique profile-field index (F-281,
 * F-287): the two requests both read "free", and the index is what said no. Null
 * when the violation belongs to anything else, which the caller maps or rethrows.
 */
export async function profileValueCollision(error: unknown): Promise<ConflictError | null> {
  const key = profileKeyOfUniqueViolation(error);
  if (key === null) return null;
  const definition = await findProfileFieldByKey(key);
  return new ConflictError({
    messageKey: "profile_field.value_taken",
    params: { label: definition?.label ?? key },
  });
}
