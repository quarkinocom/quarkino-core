import { ForbiddenError, NotFoundError } from "../../utils/app-error.js";
import { permissionGranted } from "../authz/catalog.js";
import type { AdminIdentity } from "../../plugins/auth.plugin.js";
import { prisma } from "../../database/prisma.js";

/**
 * "May this admin administer THIS organisation?" (M33 T33.4c AC2)
 *
 * The permission gate on each route answers a different question. Since T33.4b
 * a capability set is an answer about the acting context, so `memberships.edit`
 * means "may edit memberships **here**" — and every route on this surface names
 * an organisation in its path, which may not be here at all. Without this check
 * an org admin sends `X-Organization: their-own`, passes the gate on their own
 * role, and then edits `/admin/organizations/<someone-else>/members`.
 *
 * That is the whole of AC2, and the breakdown's test note says the cross-org
 * attempt must be written per endpoint "because that is where a missed scope
 * check hides". So there is one function, and a meta-test asserts every route
 * under `/admin/organizations/:id` calls it — the same treatment T33.3c gave
 * the record-scope rule, for the same reason: a review rule decays, and this one
 * would decay the first time somebody adds a fourteenth endpoint.
 *
 * ## Two ways to pass, and only two
 *
 * **Acting at root** is the platform administrator: root is the instance
 * itself, so a caller who holds the permission there holds it over every
 * organisation. This is what makes "create an organisation" expressible at all
 * — before the organisation exists there is no context to act in.
 *
 * **Acting inside the organisation named in the path** is the organisation
 * admin. Their authority is bounded by the context they are already in, so
 * "their own organisation and nothing outside it" needs no extra list to
 * maintain: it is `acting.id === target`, and T33.4b already proved the acting
 * id cannot be forged.
 *
 * ## A cross-organisation attempt is a 404, not a 403
 *
 * The same reasoning per-entry visibility used: a caller must not be able to
 * learn that an organisation exists by watching the status code change. A 403
 * here would mean "this organisation is real and you may not touch it", which
 * is exactly the fact AC2 of T33.4b spent an error message hiding.
 */

/** Refusing to say whether the organisation exists. */
const NOT_FOUND = () => new NotFoundError({ messageKey: "organization.not_found" });

export function mayAdministerOrganization(admin: AdminIdentity, organizationId: string): boolean {
  return admin.organization.isRoot || admin.organization.id === organizationId;
}

/**
 * Assert it, and 404 otherwise.
 *
 * Takes the whole identity rather than an id so a caller cannot accidentally
 * pass the TARGET organisation as the acting one — which reads correctly, type
 * checks, and disables the check.
 */
export function assertMayAdministerOrganization(
  admin: AdminIdentity,
  organizationId: string,
): void {
  if (!mayAdministerOrganization(admin, organizationId)) throw NOT_FOUND();
}

/**
 * The organisation named in the path, once the caller has been shown to be
 * allowed to administer it.
 *
 * Checks authority BEFORE the row is read, so a caller acting elsewhere gets
 * the same 404 whether the organisation exists or not — a version that loaded
 * first and checked second would leak existence through timing and through the
 * distinction between "no such row" and "not yours".
 */
export async function organizationForAdmin(admin: AdminIdentity, organizationId: string) {
  assertMayAdministerOrganization(admin, organizationId);
  const organization = await prisma.organization.findUnique({ where: { id: organizationId } });
  if (!organization) throw NOT_FOUND();
  return organization;
}

/**
 * Whether the caller holds a permission in the context they are acting in.
 *
 * The route's own gate has already answered this; this exists for the places a
 * service has to make a finer decision than a route can — e.g. only a platform
 * admin may change an organisation's `key`.
 */
export function holdsHere(admin: AdminIdentity, permission: string): boolean {
  return permissionGranted(admin.grants, permission);
}

/** Platform-wide authority: acting at root AND holding the permission there. */
export function isPlatformAdmin(admin: AdminIdentity, permission: string): boolean {
  return admin.organization.isRoot && holdsHere(admin, permission);
}

/** Refuse an act only a platform administrator may perform. */
export function assertPlatformAdmin(admin: AdminIdentity, permission: string): void {
  if (!isPlatformAdmin(admin, permission)) {
    throw new ForbiddenError({ messageKey: "organization.platform_admin_required" });
  }
}
