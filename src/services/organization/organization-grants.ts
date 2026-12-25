import { findOperatorsOfOrganization } from "../../repositories/authz/admin-reach.repository.js";
import { parseGrant } from "../authz/actions.js";
import { resolveScopedCapabilities } from "../authz/capability-resolver.js";
import { permissionGranted } from "../authz/catalog.js";
import { scopedPermissionsFor } from "../authz/permission-resolver.js";
import { contactAddressOf } from "../notifications/contact-address.js";
import { getOpsRecipients } from "../settings/notification-settings.js";
import { pickActingOrganization, scopedCapabilitiesForContext } from "./acting-organization.js";
import { ROOT_ORGANIZATION_ID } from "./constants.js";
import { resolveMemberships } from "./membership.service.js";

/**
 * What an account may do in one organisation, resolved the way a request of
 * theirs acting there is: their memberships, that organisation as the acting
 * one, their capabilities replaced by what their role there grants (F-081).
 * Empty for somebody who is not an active member there: a right held at the
 * root is not a right in an organisation the person does not belong to.
 *
 * For work done after the request, or about somebody other than the caller: a
 * queued export or report, a schedule, a person a case is given to. Their
 * global grants (`resolvePermissions`) answer for the root alone.
 */
export async function permissionsInOrganization(
  userId: string,
  organizationId: string,
): Promise<string[]> {
  const [globalScoped, memberships] = await Promise.all([
    resolveScopedCapabilities(userId),
    resolveMemberships(userId),
  ]);
  const membership = memberships.find(
    (candidate) => candidate.organizationId === organizationId && candidate.effective === "ACTIVE",
  );
  if (!membership) return [];
  const acting = pickActingOrganization(membership.organizationKey, memberships);
  return scopedPermissionsFor(await scopedCapabilitiesForContext(globalScoped, acting));
}

/**
 * What an account may do to a row of one organisation, when nothing says which
 * organisation they acted in: what they hold there, and what they hold at the
 * root for every organisation (`:all_orgs`). A plain right at the root is the
 * root's own and adds nothing.
 *
 * Only for work that kept the person and the row but not the acting
 * organisation. A request, or a job that names its organisation, asks
 * {@link permissionsInOrganization}: acting in an organisation replaces what is
 * held at the root, and this does not.
 */
export async function permissionsOverOrganization(
  userId: string,
  organizationId: string,
): Promise<string[]> {
  const there = await permissionsInOrganization(userId, organizationId);
  if (organizationId === ROOT_ORGANIZATION_ID) return there;
  const atRoot = await permissionsInOrganization(userId, ROOT_ORGANIZATION_ID);
  return [...new Set([...there, ...atRoot.filter((g) => parseGrant(g).orgScope === "all_orgs")])];
}

/**
 * Whom to tell about something that stopped in one organisation, as `notify`
 * takes it: its own ops inbox (the instance's where it names none, #153), and
 * its people who hold the permission and can put it right. For the root it is
 * the ops inbox alone, as it always was.
 */
export async function noticeTo(
  organizationId: string,
  permission: string,
): Promise<{ admin?: string[]; organization: { id: string; isRoot: boolean } }> {
  const isRoot = organizationId === ROOT_ORGANIZATION_ID;
  const organization = { id: organizationId, isRoot };
  if (isRoot) return { organization };
  const addresses = new Set(await getOpsRecipients(organization));
  for (const person of await findOperatorsOfOrganization(organizationId)) {
    const address = contactAddressOf(person);
    if (!address) continue;
    const held = await permissionsInOrganization(person.id, organizationId);
    if (permissionGranted(held, permission)) addresses.add(address);
  }
  return { organization, ...(addresses.size > 0 ? { admin: [...addresses] } : {}) };
}
