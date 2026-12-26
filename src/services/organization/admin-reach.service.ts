import type { Prisma } from "../../generated/prisma/client.js";
import {
  closeAdminDoor,
  findAccountRole,
  findMembersWithoutTheDoor,
  findReachingMemberships,
  holdsLiveRootRole,
  openAdminDoor,
  openAdminDoorAlone,
  roleGrantsAnything,
} from "../../repositories/authz/admin-reach.repository.js";
import { invalidateUser } from "../authz/capability-resolver.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import { organizationById, resolveSettingValue } from "../settings/setting-resolution.js";

/**
 * Back-office reach by invitation (#181 B2, D-011 O2, K2).
 *
 * An operator a seller invites with a role must be able to open `/admin`, where
 * they act in that seller's organisation and nowhere else. `/admin` admits only
 * an account whose `role` is `ADMIN`, so accepting such an invitation sets it.
 *
 * That is safe because the flag is a door and not a grant. What an operator may
 * do is read per request from their memberships and root role assignments; an
 * `ADMIN` with no role reaches nothing beyond their own account, which
 * `test/endpoint/_meta/roleless-admin-reach.test.ts` holds for every operation.
 *
 * The door closes again, audited, when the account holds no root role in force
 * and no membership that reaches: a removal, a suspension, an expiry or a role
 * taken away. Lifting a suspension, or giving a member a role, opens it again
 * under the same setting.
 *
 * ## The setting narrows, it never widens
 *
 * `organization_members_reach_admin`, on by default. The instance's answer and
 * the organisation's override must BOTH be on. An organisation may refuse reach
 * to its members; it cannot grant it where the instance said no.
 */
export const ADMIN_REACH_SETTING = "organization_members_reach_admin";

/** Whether members of this organisation are given the back-office door. */
export async function reachAllowedIn(organizationId: string): Promise<boolean> {
  const instance = await resolveSettingValue(ADMIN_REACH_SETTING);
  const own = await resolveSettingValue(ADMIN_REACH_SETTING, organizationById(organizationId));
  return instance !== false && own !== false;
}

/**
 * Decided BEFORE the acceptance transaction: whether accepting an invitation
 * with this role, into this organisation, should open the door.
 */
export async function acceptanceOpensDoor(
  organizationId: string,
  roleId: string | null,
): Promise<boolean> {
  if (!roleId) return false;
  return (await roleGrantsAnything(roleId)) && (await reachAllowedIn(organizationId));
}

/** Inside the acceptance transaction: open the door. True when it was closed. */
export function openDoorInAcceptance(tx: Prisma.TransactionClient, userId: string) {
  return openAdminDoor(tx, userId);
}

export function auditReachGranted(input: {
  userId: string;
  organizationId: string;
  invitationId?: string;
  cause: "invitation_accepted" | "membership_changed" | "organization_reactivated";
}) {
  return recordAudit({
    actorId: input.userId,
    action: AuditAction.AccountAdminReachGranted,
    targetType: AuditTargetType.User,
    targetId: input.userId,
    organizationId: input.organizationId,
    metadata: {
      cause: input.cause,
      ...(input.invitationId ? { invitationId: input.invitationId } : {}),
    },
  });
}

export type ReachCause =
  | "membership_removed"
  | "membership_suspended"
  | "membership_expired"
  | "membership_changed"
  | "organization_reactivated";

/**
 * Open or close the door after a membership changed, as the account now stands.
 *
 * Opens it when a membership reaches in an organisation whose setting allows
 * it; closes it when nothing does and no root role is in force. Only a door
 * reach opened closes (`User.adminReachSince`): an administrator an operator
 * made stays one whatever their memberships, and closing changes nothing on the
 * account but its role.
 */
export async function reconsiderAdminReach(
  userId: string,
  cause: ReachCause,
  context: { organizationId: string; actorId: string | null },
  now: Date = new Date(),
): Promise<"opened" | "closed" | "unchanged"> {
  const role = await findAccountRole(userId);
  if (role === null) return "unchanged";
  const reaching = await findReachingMemberships(userId, now);
  // The same test opens and keeps the door: a membership that reaches, in an
  // organisation whose setting allows it.
  const allowed: string[] = [];
  for (const organizationId of reaching) {
    if (await reachAllowedIn(organizationId)) allowed.push(organizationId);
  }

  if (role !== "ADMIN") {
    if (allowed.length === 0) return "unchanged";
    const opened = await openAdminDoorAlone(userId);
    if (!opened) return "unchanged";
    await invalidateUser(userId);
    await auditReachGranted({
      userId,
      organizationId: allowed.includes(context.organizationId)
        ? context.organizationId
        : allowed[0]!,
      cause: cause === "organization_reactivated" ? cause : "membership_changed",
    });
    return "opened";
  }

  if (allowed.length > 0 || (await holdsLiveRootRole(userId, now))) return "unchanged";
  // Only a door reach opened closes, and nothing else on the account changes.
  if (!(await closeAdminDoor(userId))) return "unchanged";
  await invalidateUser(userId);
  await recordAudit({
    actorId: context.actorId,
    action: AuditAction.AccountAdminReachRevoked,
    targetType: AuditTargetType.User,
    targetId: userId,
    organizationId: context.organizationId,
    metadata: { cause },
  });
  return "closed";
}

/**
 * Open the door again for the members of an organisation that is active again.
 *
 * Suspending one closes no door by itself, but a member's other reason ending
 * meanwhile does: a membership of a suspended organisation reaches nothing. With
 * the organisation back it reaches again, and no change to the membership comes
 * to say so. Each account is decided on its own, so a second call finishes what
 * an interrupted one left.
 */
export async function reopenAdminReachOf(organizationId: string, actorId: string): Promise<void> {
  for (const userId of await findMembersWithoutTheDoor(organizationId)) {
    await reconsiderAdminReach(userId, "organization_reactivated", { organizationId, actorId });
  }
}
