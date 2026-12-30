import { prisma } from "../../database/prisma.js";
import { ForbiddenError } from "../../utils/app-error.js";
import { anyGrantCovers, grantCovers, parseGrant } from "./actions.js";
import { CAPABILITIES, type Capability, type CapabilitySet } from "./capabilities.js";
import { isDeclaredPermission, permissionGranted } from "./catalog.js";
import { resolveCapabilities, resolveCapabilitiesUncached } from "./capability-resolver.js";
import { roleLabel } from "./role-label.js";
import { liveGrantFilter } from "./grant-expiry.js";
import { permissionsForCapabilities, scopedPermissionsFor } from "./permission-resolver.js";
import {
  capabilitiesForContext,
  pickActingOrganization,
  scopedCapabilitiesForContext,
  type ActingOrganization,
} from "../organization/acting-organization.js";
import { resolveMemberships } from "../organization/membership.service.js";

/**
 * "Why was I denied?" (#151, M34).
 *
 * A 403 says `auth.you_do_not_have_permission_to` and nothing else, which is
 * correct for the caller who hit it and useless for the operator holding the
 * support ticket. The information exists — it is spread across a role's grants,
 * an alias table, a membership, and the acting organisation — and reassembling
 * it by hand is exactly the work this replaces.
 *
 * ## It re-runs the decision, it does not re-implement it
 *
 * The verdict here comes from the same `permissionGranted(permissionsForCapabilities(…))`
 * call the route gate makes, over capabilities resolved by the same functions,
 * in the same order `authenticateAdmin` resolves them. Only the REASON is new,
 * and a reason is derived by inspecting which input was empty — never by asking
 * the question a second way. T33.1e removed one second authority on purpose; a
 * diagnostic that quietly grew into another would be the same bug wearing a
 * helpful face, and the day the two disagreed the explanation would be the
 * thing people believed.
 *
 * ## It is a diagnostic ABOUT a person, not a way to read one
 *
 * The subject is named with the closed actor shape (#545 AC4) and nothing else.
 * No email, no status detail beyond the coarse reason, no membership list —
 * everything here is answerable as "your grants do not cover this", and an
 * explanation that leaked a directory would be a worse disclosure than the 403
 * it explains.
 */

/**
 * Why the answer is what it is. Codes, not sentences: the panel localises them,
 * and a client that switches on a code cannot be broken by rewording.
 *
 * Ordered as the real request pipeline decides, because the FIRST thing that
 * refuses is the thing to fix — telling an operator to widen a role when the
 * account is deactivated sends them to the wrong screen.
 */
export const DENIAL_REASONS = [
  /** Allowed. The diagnostic answers both ways, which is what makes it a QA tool. */
  "granted",
  /** No such permission in the catalog — a typo, or a content type that is gone. */
  "unknown_permission",
  /** The account is not an administrator, so no admin route is reachable at all. */
  "no_admin_identity",
  /** Deactivated, blocked, or erased. `authenticateAdmin` refuses before any gate. */
  "account_not_active",
  /** Not an active member of the organisation asked about. */
  "not_a_member",
  /** They held it, and the grant's end date has passed (#150). */
  "grant_expired",
  /** They hold no role in this context, so their grant set is empty. */
  "no_roles_in_context",
  /** Held on the instance, but the role they hold INSIDE this organisation lacks it. */
  "capability_not_in_organization_role",
  /** A grant matches, but it is a wildcard and the resource is install-tier. */
  "developer_tier_not_reachable_by_wildcard",
  /** Roles exist, none of their grants covers it. The ordinary case. */
  "no_grant_covers",
] as const;

export type DenialReason = (typeof DENIAL_REASONS)[number];

/** One of the subject's roles, and what it has to say about this permission. */
export interface ExplainedRole {
  key: string;
  name: string;
  label: string;
  labelKey: string | null;
  level: number;
  /** The grant string in THIS role that covers the permission, or null. */
  coversVia: string | null;
}

export interface PermissionExplanation {
  permission: string;
  /** Whether the permission exists in the catalog at all. */
  declared: boolean;
  allowed: boolean;
  reason: DenialReason;
  /** The context the answer was computed in — the same one a request would act in. */
  organization: { key: string; name: string; isRoot: boolean } | null;
  /** The roles that were consulted, in the acting context. */
  roles: ExplainedRole[];
  /** The grant that allowed it, when it was allowed. */
  coveredBy: string | null;
  /**
   * What would fix it: capabilities that cover this permission and that the
   * subject does not hold. Empty when they already hold it, and empty when the
   * refusal is not about grants at all.
   */
  missingCapabilities: Capability[];
}

/** The subject could not be looked up. Distinguished so the controller can 404. */
export const SUBJECT_NOT_FOUND = Symbol("subject-not-found");

/**
 * Which of a role's grants covers the permission, expanded through the aliases.
 *
 * Matched on the PARSED permission and returned RAW (#989): the explanation
 * names what the operator actually holds, suffix included, because
 * `content.*.edit:own` and `content.*.edit` are different answers to "why can
 * they only see some of them". Matching on the raw string instead would have
 * made a suffixed grant invisible to the explainer — so an operator who DOES
 * hold the permission would be told no role grants it.
 */
function coveringGrant(grants: readonly string[], wanted: string): string | null {
  return grants.find((grant) => grantCovers(parseGrant(grant).permission, wanted)) ?? null;
}

/**
 * The capabilities that would deliver this permission.
 *
 * Computed by expanding each one and asking the real matcher, so a capability
 * whose expansion is deliberately read-shaped — `audit:read` — is never
 * suggested as the fix for a write.
 */
function capabilitiesCovering(wanted: string): Capability[] {
  return CAPABILITIES.filter((capability) =>
    permissionGranted(permissionsForCapabilities([capability]), wanted),
  );
}

function answer(partial: Partial<PermissionExplanation> & { permission: string }) {
  return {
    declared: true,
    allowed: false,
    reason: "no_grant_covers" as DenialReason,
    organization: null,
    roles: [],
    coveredBy: null,
    missingCapabilities: [],
    ...partial,
  } satisfies PermissionExplanation;
}

/**
 * Explain one permission for one subject, in one organisation context.
 *
 * `organizationKey` is the same choice the `x-organization` header makes on a
 * real request: absent means the instance itself, which is what every request
 * meant before organisations existed.
 */
export async function explainPermission(
  subjectUserId: string,
  permission: string,
  organizationKey?: string,
  options: {
    /**
     * The one organisation this caller may ask about, or undefined for a caller
     * who may ask about any (#1116). Any other organisation is answered exactly
     * as an unknown one is — `not_a_member`, no name, no roles — because it IS
     * one, from where the caller stands.
     */
    confinedTo?: string;
  } = {},
): Promise<PermissionExplanation | typeof SUBJECT_NOT_FOUND> {
  if (!isDeclaredPermission(permission)) {
    return answer({ permission, declared: false, reason: "unknown_permission" });
  }

  const subject = await prisma.user.findUnique({
    where: { id: subjectUserId },
    select: { id: true, role: true, status: true, deletedAt: true },
  });
  if (!subject) return SUBJECT_NOT_FOUND;

  if (subject.role !== "ADMIN") return answer({ permission, reason: "no_admin_identity" });
  if (subject.deletedAt || subject.status !== "ACTIVE") {
    return answer({ permission, reason: "account_not_active" });
  }

  const [globalCapabilities, memberships] = await Promise.all([
    resolveCapabilities(subject.id).then((c): CapabilitySet => new Set(c)),
    resolveMemberships(subject.id),
  ]);

  let acting: ActingOrganization;
  try {
    acting = pickActingOrganization(organizationKey, memberships);
  } catch (error) {
    // The same refusal the real request would raise, and for the same reason it
    // does not distinguish "no such organisation" from "not a member".
    if (error instanceof ForbiddenError) return answer({ permission, reason: "not_a_member" });
    throw error;
  }
  // #1116 — the query named the organisation and nothing asked whether the
  // CALLER may look there: an operator in A read B's name, who works for B and
  // their role in it. Refused with the answer an unknown organisation gets, so
  // the refusal is not itself the membership oracle it closes.
  if (options.confinedTo !== undefined && acting.key !== options.confinedTo) {
    return answer({ permission, reason: "not_a_member" });
  }

  const capabilities = await capabilitiesForContext(globalCapabilities, acting);
  // The SCOPED expansion, so the explainer sees the grants the request path
  // sees (#989). Reading the unscoped set here would make it disagree with the
  // gate about a suffixed grant — and this endpoint exists precisely to be
  // believed about that. `capabilities` above is still the set
  // `missingCapabilities` subtracts from, which is a question about what a role
  // grants rather than about how far it reaches.
  const held = scopedPermissionsFor(
    await scopedCapabilitiesForContext([...globalCapabilities], acting),
  );
  const allowed = permissionGranted(held, permission);

  const organization = { key: acting.key, name: acting.name, isRoot: acting.isRoot };
  const roles = await explainRoles(subject.id, acting, permission);

  if (allowed) {
    return answer({
      permission,
      allowed: true,
      reason: "granted",
      organization,
      roles,
      coveredBy: coveringGrant(held, permission),
    });
  }

  return answer({
    permission,
    organization,
    roles,
    missingCapabilities: capabilitiesCovering(permission).filter((c) => !capabilities.has(c)),
    reason: denialReason({
      permission,
      held,
      globallyHeld: permissionsForCapabilities(globalCapabilities),
      // What they WOULD hold if nothing had expired. The difference between the
      // two sets is the whole of "it worked yesterday" (#150).
      heldIgnoringExpiry: permissionsForCapabilities(
        await resolveCapabilitiesUncached(subject.id, { includeExpired: true }),
      ),
      roleCount: roles.length,
      isRoot: acting.isRoot,
    }),
  });
}

/**
 * Which refusal to name, given the inputs the decision was made from.
 *
 * A pure function, and separated for a reason worth stating: one of these
 * answers cannot be reached through the database TODAY. Roles grant coarse
 * capabilities, the alias table expands them to concrete permission strings,
 * and none of those strings is a wildcard over an install-tier resource — so
 * `developer_tier_not_reachable_by_wildcard` describes a rule `permissionGranted`
 * enforces right now against a grant nothing can yet produce. When T33.2c lets
 * roles grant permissions directly, `*.config` becomes writable and the branch
 * goes live. Rather than ship an unproven branch that would then mislabel that
 * refusal as `no_grant_covers`, the derivation is testable on its own.
 *
 * 🔴 #989 did NOT change this, and the note is here because it looks as though
 * it should have. That issue made the SCOPE suffix grantable — a role may now
 * hold `content:manage@own` — and it deliberately did not make the permission
 * STRING grantable. A role still grants capabilities, `expandAlias` still
 * decides which permissions each covers, and no capability expands to a
 * wildcard over an install-tier resource. So this branch is still unreachable
 * from the database, for the same reason, and the test that proves the
 * derivation is still the only thing exercising it.
 *
 * Order is the pipeline's, because the FIRST thing that refused is the thing to
 * fix — and where two answers are both true, the more actionable one wins.
 */
export function denialReason(input: {
  permission: string;
  /** The caller's grants in the acting context, alias-expanded. */
  held: readonly string[];
  /** Their grants at the instance, for telling a narrowing from an absence. */
  globallyHeld: readonly string[];
  /** What they would hold if no grant had expired, for telling a lapse from an absence (#150). */
  heldIgnoringExpiry?: readonly string[];
  roleCount: number;
  isRoot: boolean;
}): DenialReason {
  // A grant DOES match and the answer is still no: the only rule that does that
  // is the one refusing a wildcard on an install-tier resource. Detected by
  // asking the two real matchers rather than by re-stating the rule here.
  if (anyGrantCovers(input.held, input.permission)) {
    return "developer_tier_not_reachable_by_wildcard";
  }
  // It worked yesterday. Checked before the emptier answers, because "your
  // contract ended on Friday" is the sentence the support ticket needs and
  // "this account holds no role" is technically true and useless (#150).
  //
  // BOTH halves are required. "The expired-inclusive set covers it" alone is
  // true of anybody who holds the permission at the instance and is asking
  // about an organisation, where nothing has expired at all — so the live
  // instance-wide set must NOT cover it. The pair means exactly: you would hold
  // this if nothing had lapsed, and you do not.
  if (
    input.heldIgnoringExpiry &&
    permissionGranted(input.heldIgnoringExpiry, input.permission) &&
    !permissionGranted(input.globallyHeld, input.permission)
  ) {
    return "grant_expired";
  }
  // Holding no role at all comes next, even inside an organisation where they
  // also hold the capability globally. Both sentences are true there, and this
  // one is the actionable half: "your role here does not carry it" sends an
  // operator to edit a role that does not exist.
  if (input.roleCount === 0) return "no_roles_in_context";
  // Held on the instance and lost on the way in: the narrowing is the answer.
  if (!input.isRoot && permissionGranted(input.globallyHeld, input.permission)) {
    return "capability_not_in_organization_role";
  }
  return "no_grant_covers";
}

/**
 * The roles consulted, and what each one had to say.
 *
 * Which roles those are depends on the context, exactly as the capability
 * resolution does: the instance reads the subject's role ASSIGNMENTS, an
 * organisation reads the single role their membership carries there. Reading
 * assignments in both places would name roles that had no say in the verdict,
 * which is the kind of explanation that sends somebody to edit the wrong role.
 */
async function explainRoles(
  userId: string,
  acting: ActingOrganization,
  permission: string,
): Promise<ExplainedRole[]> {
  const select = {
    key: true,
    name: true,
    level: true,
    capabilities: { select: { capability: true } },
  } as const;

  const roles = acting.isRoot
    ? (
        await prisma.roleAssignment.findMany({
          // Only LIVE grants had a say in the verdict (#150). An expired one is
          // reported through the `grant_expired` reason, not by listing a role
          // that granted nothing.
          where: { userId, ...liveGrantFilter() },
          select: { role: { select } },
          orderBy: { role: { level: "desc" } },
        })
      ).map((a) => a.role)
    : acting.roleId
      ? [await prisma.role.findUniqueOrThrow({ where: { id: acting.roleId }, select })]
      : [];

  const known = new Set<string>(CAPABILITIES);
  return roles.map((role) => {
    const grants = permissionsForCapabilities(
      role.capabilities.map((c) => c.capability).filter((c): c is Capability => known.has(c)),
    );
    return {
      key: role.key,
      name: role.name,
      ...roleLabel(role),
      level: role.level,
      coversVia: permissionGranted(grants, permission) ? coveringGrant(grants, permission) : null,
    };
  });
}
