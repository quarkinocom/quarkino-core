import { prisma } from "../../database/prisma.js";
import type { MembershipStatus, OrganizationStatus } from "../../generated/prisma/enums.js";
import { ROOT_ORGANIZATION_KEY } from "./constants.js";
import { isExpired } from "../authz/grant-expiry.js";

/**
 * Resolving what a person may do inside an organisation (M33 T33.4a).
 *
 * Two statuses answer that, and they are deliberately separate rows: the
 * membership's own — this person's standing in this organisation — and the
 * organisation's. Collapsing them into one column would lose the difference
 * between "we suspended her" and "we suspended the company", and the second one
 * has to be undoable without having to remember what the first one said.
 *
 * ## The organisation can only ever narrow
 *
 * An organisation's status never *grants*. A suspended organisation suspends
 * every membership in it (AC5); reactivating it restores whatever each
 * membership already said, because those rows were never touched. The same rule
 * the visibility work settled on one level up: the failure mode is always "less
 * access than expected", which somebody can fix, rather than "more", which
 * nobody notices.
 */

/** What a membership resolves to once its organisation has had its say. */
export type EffectiveStatus = MembershipStatus;

export interface ResolvedMembership {
  organizationId: string;
  organizationKey: string;
  organizationName: string;
  organizationStatus: OrganizationStatus;
  /** The role held INSIDE this organisation; null means a member with no back-office role. */
  roleId: string | null;
  /** The membership row's own status, untouched by the organisation's. */
  declared: MembershipStatus;
  /** When this membership stops applying (#150); null means it does not. */
  expiresAt: Date | null;
  /**
   * Its date has passed. A separate fact rather than a third status value: the
   * effective status narrows to SUSPENDED either way, and a client that could
   * not tell an expiry from a suspension would render the wrong sentence and
   * offer the wrong button.
   */
  expired: boolean;
  /** What it actually means right now. */
  effective: EffectiveStatus;
  isRoot: boolean;
}

/**
 * The organisation's status applied to a membership's.
 *
 * Exported so the rule is testable on its own and has exactly one definition —
 * a second `if (org.status !== "ACTIVE")` written somewhere else is how the two
 * would drift apart.
 */
export function effectiveStatus(
  declared: MembershipStatus,
  organizationStatus: OrganizationStatus,
  expiresAt: Date | null = null,
  now: Date = new Date(),
): EffectiveStatus {
  // An elapsed membership narrows in the same direction and for the same
  // reason (#150): the row is left saying what it said, so extending the date
  // restores it, and the failure mode stays "less access than expected".
  if (isExpired(expiresAt, now)) return "SUSPENDED";
  // ARCHIVED is at least as restrictive as SUSPENDED, so both land here rather
  // than ARCHIVED being a third answer callers would each have to interpret.
  return organizationStatus === "ACTIVE" ? declared : "SUSPENDED";
}

/** Every organisation this person belongs to, with the rule already applied. */
export async function resolveMemberships(userId: string): Promise<ResolvedMembership[]> {
  const rows = await prisma.membership.findMany({
    where: { userId },
    select: {
      organizationId: true,
      roleId: true,
      status: true,
      expiresAt: true,
      organization: { select: { key: true, name: true, status: true, isRoot: true } },
    },
    // Root first, because it is the default acting context (T33.4b): an absent
    // header means the instance itself, which is what every request meant
    // before organisations existed.
    orderBy: [{ organization: { isRoot: "desc" } }, { createdAt: "asc" }],
  });

  return rows.map((row) => ({
    organizationId: row.organizationId,
    organizationKey: row.organization.key,
    organizationName: row.organization.name,
    organizationStatus: row.organization.status,
    roleId: row.roleId,
    declared: row.status,
    expiresAt: row.expiresAt,
    expired: isExpired(row.expiresAt),
    effective: effectiveStatus(row.status, row.organization.status, row.expiresAt),
    isRoot: row.organization.isRoot,
  }));
}

/**
 * The organisations this person can currently act in.
 *
 * What T33.4b's acting-organisation resolution validates against: a header
 * naming an organisation that is not in this list is refused, whether the
 * membership was suspended or the organisation was.
 */
export async function activeMemberships(userId: string): Promise<ResolvedMembership[]> {
  return (await resolveMemberships(userId)).filter((m) => m.effective === "ACTIVE");
}

/** The root organisation, which the migration guarantees exists. */
export async function rootOrganization() {
  return prisma.organization.findUniqueOrThrow({ where: { key: ROOT_ORGANIZATION_KEY } });
}
