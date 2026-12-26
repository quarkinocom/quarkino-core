import type { AdminIdentity } from "../../plugins/auth.plugin.js";
import { permissionGranted } from "./catalog.js";
import { orgScopeFor } from "./scope.js";
import type { Capability } from "./capabilities.js";
import { viewerForAdmin } from "./visibility.js";
import type { OrgScope } from "./actions.js";
import { speaksForTheInstance, type OrgReach } from "./org-reach.js";
import type { Viewer } from "./visibility.js";

/**
 * Both access axes an admin request carries, in one value (#966).
 *
 * A row can be out of reach for two unrelated reasons — it belongs to another
 * organisation, or it is restricted to roles this operator does not hold — and
 * the two are enforced by different helpers over different columns. Passing
 * them separately is what lets a caller apply one and forget the other, which
 * is exactly what happened on the six entry-layout routes: every one of them
 * passed the entry id and nothing else, while the seventh route in the same
 * file passed both.
 */
export interface AdminAccess {
  organizationId: string;
  orgScope: OrgScope;
  viewer: Viewer;
}

/**
 * The access a verified admin has for one permission.
 *
 * `permission` is the route's own — a read and a delete on the same resource
 * can have different organisation reach, so taking the caller's word for which
 * permission is in play is the only correct thing to do. Read from
 * `request.adminUser`, never from the request body or a header: the narrowing
 * must not be client input.
 */
export function adminAccess(admin: AdminIdentity, permission: string): AdminAccess {
  return {
    organizationId: admin.organization.id,
    orgScope: orgScopeFor(admin.grants, permission),
    viewer: viewerForAdmin(admin),
  };
}

/**
 * What `POST /admin/entries/{id}/unpublish` asks for, or null without it: for an act
 * whose own right is another and that takes a page off the site on the way (#258).
 */
export function publishAccess(admin: AdminIdentity): AdminAccess | null {
  return permissionGranted(admin.grants, "content.*.publish")
    ? adminAccess(admin, "content.*.publish")
    : null;
}

/**
 * Whether an operator, with one permission, speaks for the instance: a row that
 * carries no organisation (a sign-in, a delivery, the vendor bill) is theirs to
 * see, or there is nothing they can be shown of it.
 */
export function grantsSpeakForTheInstance(
  admin: { organizationId: string; grants: Iterable<string> },
  permission: string,
): boolean {
  return speaksForTheInstance({
    organizationId: admin.organizationId,
    orgScope: orgScopeFor(admin.grants, permission),
  });
}

/**
 * How far an operator reads the audit log with one permission (#1113): every
 * row for whoever speaks for the instance (the root organisation, or the
 * permission held with `:all_orgs`), and the acting organisation's otherwise.
 *
 * One function for every read of the log, whatever it is shaped as: the list,
 * one entry, the support visits and the dashboard's activity tile. The log is
 * the instance's record, so the root's view does not depend on how its role was
 * granted; a second copy of the rule is a second answer to who sees what.
 */
export function auditReachOf(
  admin: { organizationId: string; grants: Iterable<string> },
  permission: string,
): OrgReach {
  const reach: OrgReach = {
    organizationId: admin.organizationId,
    orgScope: orgScopeFor(admin.grants, permission),
  };
  return speaksForTheInstance(reach) ? { ...reach, orgScope: "all_orgs" } : reach;
}

/**
 * The access a WORKER acts with, for one organisation (#1025).
 *
 * A queue job has no request and therefore no acting organisation of its own:
 * it acts for the organisation of the row it was authorised against, which the
 * job record carries. Naming that here keeps the required-parameter rule intact
 * for callers that genuinely have no admin identity, instead of re-opening a
 * default on the signature for everybody.
 *
 * The viewer holds `instance:manage`, which `seesRestrictedEntries` reads as
 * "sees restricted rows". That is correct and it is the point worth stating: a
 * worker writing a sister entry for a RESTRICTED source must not be blocked by
 * a restriction that exists to hide the row from people, not from the system.
 */
export function systemAccessFor(organizationId: string): AdminAccess {
  return {
    organizationId,
    orgScope: "own_org",
    viewer: {
      kind: "admin",
      roleIds: [],
      capabilities: new Set<Capability>(["instance:manage"]),
    },
  };
}

/**
 * Whether this operator may open an account (`/admin/users/{id}`): whoever
 * speaks for the instance. Anyone else sees the acting organisation's people
 * (`/admin/people`), and a link to a person has to lead there (#222).
 */
export function opensAccounts(admin: AdminIdentity): boolean {
  return speaksForTheInstance(adminAccess(admin, "users.view"));
}
