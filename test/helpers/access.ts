import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";
import { NO_CAPABILITIES } from "../../src/services/authz/capabilities.js";
import type { AdminAccess } from "../../src/services/authz/admin-access.js";
import type { OrgReach } from "../../src/repositories/order/order.repository.js";

/**
 * The access a service-level test acts with (#991).
 *
 * `own_org` and the root organisation, deliberately — NOT `all_orgs`. A test
 * helper that hands out `all_orgs` turns every organisation narrowing below it
 * into a no-op, so a suite would keep passing after the narrowing was deleted.
 * Tests that build their rows in the root organisation, which is all of them
 * unless they say otherwise, are narrowed by this exactly as production is.
 *
 * The viewer holds no roles, which `whereFor` reads as "sees unrestricted rows
 * only". A test that needs a restricted row must say so by passing its own.
 */
export function rootAccess(overrides: Partial<AdminAccess> = {}): AdminAccess {
  return {
    organizationId: ROOT_ORGANIZATION_ID,
    orgScope: "own_org",
    viewer: { kind: "admin", roleIds: [], capabilities: NO_CAPABILITIES },
    ...overrides,
  };
}

/**
 * The organisation reach a service-level test acts with (#850, #1052).
 *
 * `own_org` and root, for the same reason `rootAccess` is: a helper handing out
 * `all_orgs` turns every narrowing beneath it into a no-op, and the suite keeps
 * passing after the narrowing is deleted.
 */
export function rootReach(overrides: Partial<OrgReach> = {}): OrgReach {
  return { organizationId: ROOT_ORGANIZATION_ID, orgScope: "own_org", ...overrides };
}
