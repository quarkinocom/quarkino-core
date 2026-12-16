import type { ProfileFieldDefinition } from "../../../generated/prisma/client.js";

/**
 * Whose field is it, and must they answer it (M35 T34.5b).
 *
 * Two questions, kept apart. Quark's `persons_fields` separated **presence**
 * from **obligation** and that is the part it got right: "an accountant is asked
 * for a VAT number" and "an accountant must answer it" are different decisions,
 * and one flag for both forces every optional question to be mandatory for
 * somebody.
 *
 * Pure. It takes the definitions, the roles the person actually holds, and the
 * surface being written — no database, no request. Which is what lets the
 * strictest-wins rule be asserted directly rather than through a save.
 */

/**
 * The places this codebase writes profile values.
 *
 * Two, not the three the original breakdown named. `registration` is absent
 * because nothing collects profile data at sign-up here — an account is created
 * from an email or a Google token, and the first opportunity to ask anything IS
 * the self-service profile. A surface nothing reads is dead configuration, and
 * this milestone exists to remove that, not to add it.
 */
export const PROFILE_SURFACES = ["profile", "operator"] as const;
export type ProfileSurface = (typeof PROFILE_SURFACES)[number];

export function isProfileSurface(value: string): value is ProfileSurface {
  return (PROFILE_SURFACES as readonly string[]).includes(value);
}

/** A field as it applies to one person, on one surface. */
export interface EffectiveProfileField {
  definition: ProfileFieldDefinition;
  /** Must this person answer it here. */
  required: boolean;
}

function intersects(ids: readonly string[], held: ReadonlySet<string>): boolean {
  return ids.some((id) => held.has(id));
}

/**
 * Is the field shown at all, to somebody holding `roleIds`, on `surface`?
 *
 * An empty list means "all" in both columns. That is what makes the feature
 * additive — every definition T34.5a created has two empty lists and keeps
 * behaving exactly as it did — and it means narrowing a field is a deliberate
 * act rather than the default nobody chose.
 */
export function isPresent(
  definition: ProfileFieldDefinition,
  roleIds: ReadonlySet<string>,
  surface: ProfileSurface,
): boolean {
  if (definition.surfaces.length > 0 && !definition.surfaces.includes(surface)) return false;
  if (definition.involvedRoleIds.length === 0) return true;
  return intersects(definition.involvedRoleIds, roleIds);
}

/**
 * Must this person answer it?
 *
 * `isRequired` OR a held role that requires it — one sentence, so there is no
 * ambiguity about which knob wins. A person holding a role that only SEES the
 * field and another that REQUIRES it must answer: obligation is the union, which
 * is T34.5b's "strictest requirement wins" said in the only way an OR can say it.
 *
 * Requirement is computed from the roles held NOW. A field required of a role
 * somebody has since lost — or whose grant expired — stops being required for
 * them, so their next save is not blocked by an obligation nothing imposes any
 * more.
 */
export function isRequiredFor(
  definition: ProfileFieldDefinition,
  roleIds: ReadonlySet<string>,
): boolean {
  return definition.isRequired || intersects(definition.requiredRoleIds, roleIds);
}

/** Everything this person is asked, here, in the author's order. */
export function effectiveFields(
  definitions: readonly ProfileFieldDefinition[],
  roleIds: ReadonlySet<string>,
  surface: ProfileSurface,
): EffectiveProfileField[] {
  return definitions
    .filter((definition) => isPresent(definition, roleIds, surface))
    .map((definition) => ({ definition, required: isRequiredFor(definition, roleIds) }));
}
