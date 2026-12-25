import { currentOrganizationId } from "../../lib/request-context.js";
import {
  permissionsInOrganization,
  permissionsOverOrganization,
} from "../organization/organization-grants.js";
import { permissionsForCapabilities } from "./permission-resolver.js";
import {
  FULL_FIELD_ACCESS,
  PUBLIC_FIELD_ACCESS,
  fieldAccessFor,
  type FieldAccess,
} from "../fields/permission.js";
import type { Viewer } from "./visibility.js";

/**
 * Turning an actor into the question the field layer asks (M58 T58.3, #192).
 *
 * Here rather than in `src/services/fields/`, deliberately: the field registry
 * must not know how an identity is resolved — that is what keeps it pure and
 * unit-testable — and authorisation must not know what a field is. This file is
 * the seam, and it is the only one.
 */

/** A `Viewer` already carries the capability set the gate resolved once. */
export function fieldAccessForViewer(viewer: Viewer | undefined): FieldAccess {
  // 🔒 An absent or public viewer holds nothing. Fail-closed: a field that
  // declares a read permission is withheld from the public reader, which is the
  // only safe reading of "this value needs a permission".
  if (!viewer || viewer.kind !== "admin") return PUBLIC_FIELD_ACCESS;
  return fieldAccessFor(permissionsForCapabilities(viewer.capabilities));
}

/**
 * The access of the actor who invoked a write, by id.
 *
 * 🔒 A NULL actor is a SYSTEM path — the publish scheduler, a worker, a
 * migration — and holds everything. That is the opposite of
 * {@link fieldAccessForViewer}'s answer for an absent viewer, and the
 * difference is the whole point: an absent VIEWER is somebody reading without
 * an identity, and an absent ACTOR is this process acting on its own behalf.
 * Collapsing the two either breaks the scheduler or hands the public an
 * operator's fields, depending on which way it is collapsed.
 */
export async function fieldAccessForActor(
  actorId: string | null,
  /** The organisation of the write: the acting one, or the row's in a worker. */
  organizationId: string,
): Promise<FieldAccess> {
  if (!actorId) return FULL_FIELD_ACCESS;
  // In a request, what the gate has: their rights in the organisation it acts
  // in. A worker writing for somebody (a translation) knows only whose the row
  // is, and never falls back on what they hold at the root.
  const acting = currentOrganizationId();
  return fieldAccessFor(
    acting === undefined
      ? await permissionsOverOrganization(actorId, organizationId)
      : await permissionsInOrganization(actorId, acting),
  );
}
