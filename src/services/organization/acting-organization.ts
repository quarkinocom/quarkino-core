import { prisma } from "../../database/prisma.js";
import { ForbiddenError } from "../../utils/app-error.js";
import { CAPABILITIES, type Capability, type CapabilitySet } from "../authz/capabilities.js";
import { parseScopedCapability } from "../authz/capability-resolver.js";
import type { ResolvedMembership } from "./membership.service.js";

/**
 * Which organisation is this request acting as? (M33 T33.4b)
 *
 * ## The header carries the KEY, not the id
 *
 * A key is stable, readable, and already public — a client that knows the
 * organisation it belongs to knows its key. An id is not something AC2 wants
 * disclosed, and putting it in a header the client has to echo back is a slow
 * way of disclosing it.
 *
 * ## Absent means the instance itself
 *
 * The default is the ROOT organisation, and the argument is compatibility: root
 * is what every request meant before organisations existed, and the migration
 * guarantees every account is a member of it. So an untouched client keeps
 * behaving exactly as it did, and only a request that asks to act elsewhere
 * changes anything.
 *
 * The other two cases are asserted separately rather than assumed. Zero active
 * memberships cannot happen while the root membership stands — but "cannot
 * happen" is the kind of claim that needs a test, not a comment, so it is
 * refused explicitly rather than left to produce an undefined somewhere.
 *
 * ## A refusal never distinguishes its reason
 *
 * "No such organisation" and "you are not a member" answer with the same error
 * (AC2). The difference between them is exactly the fact worth hiding: an
 * attacker who can tell the two apart can enumerate the tenant list from a
 * single account.
 */

/** The header a client sends to act as an organisation other than the instance itself. */
export const ACTING_ORGANIZATION_HEADER = "x-organization";

declare const ACTING: unique symbol;

/**
 * The organisation a request acts in, as `pickActingOrganization` chose it from
 * the caller's ACTIVE memberships. Branded so that nothing else can make one:
 * a function that trusts it (`operatorScopeFor`, an audience) cannot be handed
 * an id or a hand-built object by mistake (#182 C2).
 */
export interface ActingOrganization {
  readonly [ACTING]: true;
  id: string;
  key: string;
  name: string;
  isRoot: boolean;
  /** The role held INSIDE this organisation; null means no back-office role there. */
  roleId: string | null;
}

const REFUSED = () =>
  new ForbiddenError({ messageKey: "authz.organization_unknown_or_not_a_member" });

/**
 * Pick the acting organisation from the caller's memberships.
 *
 * Takes the already-resolved memberships rather than a user id, so the
 * organisation's own status has already had its say — a membership in a
 * suspended organisation is not `ACTIVE` here and is therefore unreachable,
 * which is half of AC4.
 */
export function pickActingOrganization(
  requestedKey: string | undefined,
  memberships: readonly ResolvedMembership[],
): ActingOrganization {
  const active = memberships.filter((m) => m.effective === "ACTIVE");

  if (requestedKey) {
    const match = active.find((m) => m.organizationKey === requestedKey);
    // Deliberately the same refusal whether the organisation does not exist,
    // exists and they are not in it, or they are in it and suspended.
    if (!match) throw REFUSED();
    return toActing(match);
  }

  const root = active.find((m) => m.isRoot);
  if (root) return toActing(root);
  if (active.length === 1) return toActing(active[0]!);
  throw REFUSED();
}

function toActing(membership: ResolvedMembership): ActingOrganization {
  return <ActingOrganization>{
    id: membership.organizationId,
    key: membership.organizationKey,
    name: membership.organizationName,
    isRoot: membership.isRoot,
    roleId: membership.roleId,
  };
}

/** Read the header, tolerating the array form Fastify can produce. */
export function requestedOrganizationKey(
  headers: Record<string, string | string[] | undefined>,
): string | undefined {
  const raw = headers[ACTING_ORGANIZATION_HEADER];
  const value = Array.isArray(raw) ? raw[0] : raw;
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * The install tier survives the switch, and nothing else does.
 *
 * Acting inside an organisation REPLACES the caller's capabilities with the
 * ones their role there grants (AC1): a person who is an editor in A and
 * support in B must not carry A's powers into B, which an additive union would
 * let them do.
 *
 * `instance:manage` is the exception, for the two reasons that were settled
 * when per-entry visibility took the same exemption. Without it a holder who
 * switches into an organisation loses the ability to switch back or to repair
 * anything, which is a lock-out rather than a boundary. And it grants nothing
 * new: that holder can already assign themselves any role in any organisation.
 */
const INSTALL_TIER: Capability = "instance:manage";

/** Hoisted: the membership branch checks it per row, on the request path. */
const CAPABILITY_SET: ReadonlySet<string> = new Set<string>(CAPABILITIES);

export async function capabilitiesForContext(
  globalCapabilities: CapabilitySet,
  acting: ActingOrganization,
): Promise<CapabilitySet> {
  const scoped = await scopedCapabilitiesForContext([...globalCapabilities], acting);
  return new Set(
    scoped
      .map((raw) => parseScopedCapability(raw).capability)
      .filter((c): c is Capability => CAPABILITY_SET.has(c)),
  );
}

/**
 * The same answer, carrying each capability's SCOPE (#989).
 *
 * 🔴 This is the primary, and `capabilitiesForContext` above is a projection of
 * it rather than a sibling implementation. Two functions answering "what may
 * this admin do in this organisation" would agree on the day they were written
 * and diverge on the first change to either \u2014 and the divergence would be an
 * authorisation answer, which is the one kind that must not drift.
 *
 * Note where the scope comes from in the non-root branch: the MEMBERSHIP's
 * role, not the account's global roles. That is the existing rule for the
 * capability itself, and the scope has to follow it \u2014 a role that reaches
 * every organisation is a property of the grant a tenant made, and reading it
 * from a global role would let an instance-level grant widen somebody's reach
 * inside a tenant that never gave it to them.
 */
export async function scopedCapabilitiesForContext(
  globalScoped: readonly string[],
  acting: ActingOrganization,
): Promise<string[]> {
  // The instance itself is the pre-organisations context, so it keeps the
  // global answer untouched — an untouched client sees no change at all.
  if (acting.isRoot) return [...globalScoped];

  const granted: string[] = [];
  // Unscoped, as it has always been: the install tier is a right to set the
  // instance up, and it is not a statement about how far a query reaches.
  if (globalScoped.some((raw) => parseScopedCapability(raw).capability === INSTALL_TIER)) {
    granted.push(INSTALL_TIER);
  }
  if (!acting.roleId) return granted;

  const rows = await prisma.roleCapability.findMany({
    where: { roleId: acting.roleId },
    select: { capability: true, scope: true },
  });
  for (const row of rows) {
    if (!CAPABILITY_SET.has(row.capability)) continue;
    // The column is CHECK-constrained; anything else is a hand-edit or a value
    // this build does not know, and unscoped is the reading that widens nothing.
    const scope = row.scope === "own" || row.scope === "all_orgs" ? row.scope : null;
    granted.push(scope ? `${row.capability}@${scope}` : row.capability);
  }
  return granted;
}
