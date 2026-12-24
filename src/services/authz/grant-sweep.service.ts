import { deleteDepartmentMembershipsIn } from "../../repositories/department/department.repository.js";
import { reconsiderAdminReach } from "../organization/admin-reach.service.js";
import { prisma } from "../../database/prisma.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import { invalidateUser } from "./capability-resolver.js";

/**
 * The expired-grant sweep (#150, M34).
 *
 * The **second** of the two mechanisms the owner chose, and deliberately the
 * lesser one. `liveGrantFilter` already stops an expired grant from resolving
 * to anything, at the instant it expires — so this sweep is not what makes the
 * feature safe, and a run that is late, failed, or never deployed costs
 * housekeeping rather than access.
 *
 * What it buys is the other half: the panel stops showing dead rows, and the
 * audit log records that a grant ENDED. Without it a contractor's access simply
 * stops working one morning with nothing anywhere saying why, which is the
 * support ticket the whole milestone is trying to prevent.
 *
 * ## It reads before it deletes, on purpose
 *
 * The rows are read first so each removal can be recorded with the person and
 * the grant it took away. A `deleteMany` alone is one query and tells the log
 * nothing, and "somebody lost access at 04:00" with no row to point at is worse
 * than the state before the sweep existed.
 *
 * The cache is busted per affected user. It would expire on its own — the entry
 * is already clamped to the soonest grant expiry — but the bust is the
 * mechanism everywhere else in this codebase and a sweep that skipped it would
 * be the one write that relies on a TTL.
 */

export interface SweepResult {
  assignments: number;
  memberships: number;
}

/**
 * Remove every grant whose date has passed.
 *
 * Idempotent: a second run finds nothing, so overlapping runs are safe.
 */
export async function sweepExpiredGrants(now: Date = new Date()): Promise<SweepResult> {
  const due = { expiresAt: { not: null, lte: now } };

  const assignments = await prisma.roleAssignment.findMany({
    where: due,
    select: { userId: true, roleId: true, expiresAt: true, role: { select: { key: true } } },
  });
  const memberships = await prisma.membership.findMany({
    where: due,
    select: { userId: true, organizationId: true, expiresAt: true },
  });

  if (assignments.length > 0) {
    await prisma.roleAssignment.deleteMany({
      where: { OR: assignments.map((a) => ({ userId: a.userId, roleId: a.roleId })) },
    });
  }
  if (memberships.length > 0) {
    // A person's places on the organisation's teams stand on the membership
    // (#181), and go with it here as they do when an operator removes it.
    await prisma.$transaction([
      ...memberships.map((m) => deleteDepartmentMembershipsIn(m.organizationId, m.userId, prisma)),
      prisma.membership.deleteMany({
        where: {
          OR: memberships.map((m) => ({ userId: m.userId, organizationId: m.organizationId })),
        },
      }),
    ]);
  }

  for (const assignment of assignments) {
    await recordAudit({
      // No actor: time removed this grant, not a person. A sweep that named the
      // operator who set the date would put somebody's name on an act they did
      // not perform today.
      actorId: null,
      action: AuditAction.GrantExpired,
      targetType: AuditTargetType.User,
      targetId: assignment.userId,
      metadata: {
        kind: "role_assignment",
        roleId: assignment.roleId,
        roleKey: assignment.role.key,
        expiredAt: assignment.expiresAt?.toISOString() ?? null,
      },
    });
  }
  for (const membership of memberships) {
    await recordAudit({
      actorId: null,
      action: AuditAction.GrantExpired,
      targetType: AuditTargetType.Organization,
      targetId: membership.organizationId,
      metadata: {
        kind: "membership",
        userId: membership.userId,
        expiredAt: membership.expiresAt?.toISOString() ?? null,
      },
      organizationId: membership.organizationId,
    });
  }

  for (const userId of new Set([
    ...assignments.map((a) => a.userId),
    ...memberships.map((m) => m.userId),
  ])) {
    await invalidateUser(userId);
  }
  // #181 B2: an account whose last reason to reach `/admin` just ended loses it.
  // Time is the actor, as for the grants themselves.
  for (const membership of memberships) {
    await reconsiderAdminReach(
      membership.userId,
      "membership_expired",
      { organizationId: membership.organizationId, actorId: null },
      now,
    );
  }

  return { assignments: assignments.length, memberships: memberships.length };
}
