import {
  parseScopedCapability,
  resolveScopedCapabilities,
} from "../../authz/capability-resolver.js";
import { speaksForTheInstance } from "../../authz/org-reach.js";
import { departmentsOf } from "../../department/department.service.js";
import {
  pickActingOrganization,
  scopedCapabilitiesForContext,
  type ActingOrganization,
} from "../../organization/acting-organization.js";
import { resolveMemberships } from "../../organization/membership.service.js";
import { organizationById, resolveSettingValue } from "../../settings/setting-resolution.js";

/**
 * What one operator can reach in the helpdesk, acting in one organisation
 * (#182 C2, D-011 §8.2). Built once per request (REST) or per recheck (the
 * socket), and read by every visibility form in `visibility.ts`.
 */
export interface OperatorScope {
  userId: string;
  /** The acting organisation. */
  orgId: string;
  /** `helpdesk:oversee@all_orgs`, acting at the root: every organisation's conversations. */
  allOrgs: boolean;
  /** `helpdesk:oversee` in `orgId`. */
  oversee: boolean;
  /** `helpdesk:work` in `orgId`. */
  work: boolean;
  /** A lead of at least one department in `orgId`. */
  leads: boolean;
  /** The operator's departments in `orgId`, while their membership is in force. */
  departmentIds: readonly string[];
  /** `helpdesk_unrouted_visible_to` is `agents`, or it is `leads` and this operator leads. */
  unroutedVisible: boolean;
}

/** The account's own grants, scoped (`resolveScopedCapabilities`), before the acting organisation narrows them. */
export type ScopedCapabilities = readonly string[];

/** The organisation setting: who, besides an overseer, sees a conversation routed to no department. */
export const UNROUTED_VISIBLE_SETTING = "helpdesk_unrouted_visible_to";

const WORK = "helpdesk:work";
const OVERSEE = "helpdesk:oversee";
const ASSIGN = "helpdesk:assign";

/**
 * Build the scope.
 *
 * The capabilities come through `scopedCapabilitiesForContext`, so REST and
 * the socket read the same answer: outside the root it is the MEMBERSHIP's
 * role, never the account's global one.
 *
 * A grant scoped `@own` is read as the narrowest thing it can mean. `work@own`
 * and `oversee@own` give no queue and no organisation-wide view: what is
 * assigned to the operator is visible without either, so `@own` adds nothing.
 * Only `oversee@all_orgs`, acting at the root, reaches past the acting
 * organisation, and it implies `oversee` there. Held through an
 * organisation's role it is only that organisation's `oversee`: a seller's
 * operators never read another seller's conversations.
 *
 * Departments and lead status are the kernel's (`departmentsOf`), read every
 * time: a suspended or expired membership, a suspended organisation or a
 * deactivated department gives no place, on the next read.
 */
export async function operatorScopeFor(
  userId: string,
  acting: ActingOrganization,
  globalScoped: ScopedCapabilities,
): Promise<OperatorScope> {
  const [scoped, departmentIds, leadOf, unroutedTo] = await Promise.all([
    scopedCapabilitiesForContext(globalScoped, acting),
    departmentsOf(userId, acting.id),
    departmentsOf(userId, acting.id, { leadOnly: true }),
    resolveSettingValue(UNROUTED_VISIBLE_SETTING, organizationById(acting.id)),
  ]);

  let work = false;
  let oversee = false;
  let allOrgs = false;
  for (const raw of scoped) {
    const { capability, scope } = parseScopedCapability(raw);
    if (scope === "own") continue;
    if (capability === WORK) work = true;
    if (capability === OVERSEE) {
      oversee = true;
      // Only the instance reaches every organisation (#182 T1): an
      // organisation's role holding `@all_orgs` is that organisation's
      // overseer, never another's. The kernel passes the suffix through
      // (`scopedCapabilitiesForContext`); the helpdesk reads it at the root only.
      if (scope === "all_orgs" && acting.isRoot) allOrgs = true;
    }
  }

  const leads = leadOf.length > 0;
  return {
    userId,
    orgId: acting.id,
    allOrgs,
    oversee,
    work,
    leads,
    departmentIds,
    // Anything but `leads`, a missing row included, is the default: `agents`.
    unroutedVisible: unroutedTo !== "leads" || leads,
  };
}

/** The account acting in the organisation as a request of theirs would; null with no active membership there. */
async function actingIn(userId: string, organizationId: string) {
  const [globalScoped, memberships] = await Promise.all([
    resolveScopedCapabilities(userId),
    resolveMemberships(userId),
  ]);
  const membership = memberships.find(
    (m) => m.organizationId === organizationId && m.effective === "ACTIVE",
  );
  if (!membership) return null;
  return { acting: pickActingOrganization(membership.organizationKey, memberships), globalScoped };
}

/**
 * What one account may do in one organisation, resolved as a request of theirs
 * acting there would be: null when they hold no active membership there.
 */
export async function operatorScopeIn(
  userId: string,
  organizationId: string,
): Promise<OperatorScope | null> {
  const as = await actingIn(userId, organizationId);
  return as && operatorScopeFor(userId, as.acting, as.globalScoped);
}

/**
 * Whether the account may assign the organisation's conversations: it holds
 * `helpdesk:assign` there, resolved as {@link operatorScopeIn} resolves the
 * rest. What it may see is the scope's to say.
 */
export async function mayAssignIn(userId: string, organizationId: string): Promise<boolean> {
  const as = await actingIn(userId, organizationId);
  if (!as) return false;
  return (await scopedCapabilitiesForContext(as.globalScoped, as.acting)).some((raw) => {
    const { capability, scope } = parseScopedCapability(raw);
    return capability === ASSIGN && scope !== "own";
  });
}

/**
 * Whether this operator speaks for the whole instance: the kernel's own rule
 * (`speaksForTheInstance`: acting at the root, or holding the grant
 * `:all_orgs`), read over the helpdesk's reach. Only such an operator sees a
 * requester's account as the instance holds it, and may open a ticket for any
 * account (#182 T1); an organisation's operator sees what the organisation's
 * own records hold.
 */
export function speaksForInstance(scope: OperatorScope): boolean {
  return speaksForTheInstance({
    organizationId: scope.orgId,
    orgScope: scope.allOrgs ? "all_orgs" : "own_org",
  });
}
