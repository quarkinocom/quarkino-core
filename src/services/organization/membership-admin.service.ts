import { reconsiderAdminReach } from "./admin-reach.service.js";
import { MEMBERSHIP_CHANGED } from "../../modules/kernel/public/events.js";
import { emit } from "../events/emit.js";
import { contactAddressOf } from "../notifications/contact-address.js";
import { deleteDepartmentMembershipsIn } from "../../repositories/department/department.repository.js";
import { isExpired, liveGrantFilter } from "../authz/grant-expiry.js";
import { administratorFloorTransaction } from "../authz/guards.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../database/prisma.js";
import { whereForOrg } from "../authz/scope.js";
import { ConflictError, NotFoundError } from "../../utils/app-error.js";
import { pageMeta } from "../../utils/pagination.js";
import { invalidateUser } from "../authz/capability-resolver.js";
import { notify } from "../notifications/notify.js";
import type { MembershipStatus } from "../../generated/prisma/enums.js";
import { effectiveStatus } from "./membership.service.js";
import { membershipListContract } from "../../models/admin/organization.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { actorFromUser, type ActorRef } from "../actor/actor.js";
import {
  assertMayHandOutRole,
  assertOutranks,
  assertOutranksEveryRoleOf,
  actorAuthorityIn,
  mayGiveRole,
  resolveActorLevelIn,
  type OrganizationActor,
} from "../authz/guards.js";
import { roleDescriptionLabel, roleLabel } from "../authz/role-label.js";
import { ROOT_ORGANIZATION_ID } from "./constants.js";
import {
  countOrganizationAdmins,
  lockOrganizationAdministrators,
  ORGANIZATION_ADMIN_CAPABILITY,
} from "./last-administrator.js";
import { listDateContext } from "../settings/report-settings.js";

/**
 * The membership lifecycle as an admin surface (M33 T33.4c).
 *
 * Invite and accept live in `invitation.service.ts`; what remains is what an
 * administrator does to a membership that already exists — change the role,
 * suspend it, reactivate it, remove it. Each of those is a change to what
 * somebody may do, so each raises a notification and each is refused when it
 * would leave the organisation unadministerable.
 *
 * Every write busts the affected user's capability cache. The membership is now
 * an input to their authorisation answer (T33.4b), so a role changed here and a
 * cache left standing is a person who keeps the access that was just taken away.
 */

export interface MemberView {
  userId: string;
  /** The shared actor representation (#545). */
  user: ActorRef;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  roleId: string | null;
  roleKey: string | null;
  status: MembershipStatus;
  /** When this membership stops applying (#150); null means it does not. */
  expiresAt: string | null;
  /** Its date has passed — reported separately so a client can tell it from a suspension. */
  expired: boolean;
  /** What the status means once the organisation's own, and the expiry, have been applied. */
  effectiveStatus: MembershipStatus;
  createdAt: string;
}

const MEMBER_SELECT = {
  userId: true,
  roleId: true,
  status: true,
  expiresAt: true,
  createdAt: true,
  user: { select: { email: true, phone: true, firstName: true, lastName: true } },
  // `level` is read for the escalation guard (#978): demoting somebody out of a
  // role that outranks the actor is the quiet half of the same escalation, and
  // it cannot be checked from a key.
  role: { select: { key: true, level: true } },
  organization: { select: { status: true } },
} as const;

type MemberRow = {
  userId: string;
  roleId: string | null;
  status: MembershipStatus;
  expiresAt: Date | null;
  createdAt: Date;
  user: { email: string | null; firstName: string | null; lastName: string | null };
  role: { key: string; level: number } | null;
  organization: { status: "ACTIVE" | "SUSPENDED" | "ARCHIVED" };
};

function toView(row: MemberRow): MemberView {
  return {
    userId: row.userId,
    // Built from the row this list already joined — a second query for a name
    // already in memory would be silly.
    user: actorFromUser({ id: row.userId, ...row.user }, undefined, true),
    email: row.user.email,
    firstName: row.user.firstName,
    lastName: row.user.lastName,
    roleId: row.roleId,
    roleKey: row.role?.key ?? null,
    status: row.status,
    // The declared status is left untouched by an expiry, exactly as an
    // organisation suspension leaves it (#150), so the two facts are reported
    // separately and extending the date restores what the row already said.
    expiresAt: row.expiresAt?.toISOString() ?? null,
    expired: isExpired(row.expiresAt),
    effectiveStatus: effectiveStatus(row.status, row.organization.status, row.expiresAt),
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listMembers(organizationId: string, query: ListQueryInput) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where: bounds, orderBy, page } = membershipListContract.resolve(query, dateContext);
  // One predicate for both the rows and the count (#544 T544.4).
  const where = { ...bounds, ...whereForOrg("own_org", organizationId) };
  const [rows, total] = await Promise.all([
    prisma.membership.findMany({
      where,
      select: MEMBER_SELECT,
      orderBy,
      skip: page.skip,
      take: page.take,
    }),
    prisma.membership.count({ where }),
  ]);
  return { members: rows.map(toView), ...pageMeta(total, page) };
}

/** One member, as the admin surface sees them. */
export async function getMember(
  organizationId: string,
  userId: string,
): Promise<{ member: MemberView }> {
  return { member: toView(await memberOrThrow(organizationId, userId)) };
}

async function memberOrThrow(organizationId: string, userId: string) {
  const row = await prisma.membership.findFirst({
    where: { ...whereForOrg("own_org", organizationId), userId },
    select: MEMBER_SELECT,
  });
  if (!row) throw new NotFoundError({ messageKey: "organization.member_not_found" });
  return row;
}

/**
 * AC5 — refuse a change that would leave the organisation with no administrator.
 *
 * Only fires when there IS one to lose: an organisation that never had an admin
 * is not made worse by a change, and refusing there would make a fresh
 * organisation impossible to populate. The same shape as `assertFloorSurvives`,
 * for the same reason — "before" is what decides whether the rule applies.
 */
async function assertOrganizationKeepsAnAdmin(
  organizationId: string,
  losingUserId: string,
  tx: Prisma.TransactionClient,
): Promise<void> {
  await lockOrganizationAdministrators(tx, [organizationId]);
  const before = await countOrganizationAdmins(organizationId, undefined, tx);
  if (before === 0) return;
  if ((await countOrganizationAdmins(organizationId, losingUserId, tx)) === 0) {
    throw new ConflictError({ messageKey: "organization.would_leave_no_administrator" });
  }
}

/** Whether this member currently administers the organisation. */
async function administersOrganization(
  organizationId: string,
  userId: string,
  db: Prisma.TransactionClient = prisma,
): Promise<boolean> {
  return (
    (await db.membership.count({
      where: {
        ...whereForOrg("own_org", organizationId),
        userId,
        status: "ACTIVE",
        AND: [liveGrantFilter()],
        role: { capabilities: { some: { capability: ORGANIZATION_ADMIN_CAPABILITY } } },
      },
    })) > 0
  );
}

/**
 * F-028: suspending, dating or removing a member is acting on them, and asks
 * the rank `changeMemberRole` asks: the actor outranks the role the member
 * holds here, and in the root organisation every role they hold, because
 * there the membership is the person's way into the instance. Without it,
 * `memberships:manage` could suspend the developer out of root. A member
 * acting on their own status or membership (leaving) is asked nothing more
 * than the last-admin rule. Their own END DATE is not theirs to move: a
 * time-boxed member who could push it out would keep the access the date was
 * there to end, so `selfMay: false` asks them the rank like anybody else, and
 * nobody outranks themselves.
 */
async function assertMayActOnMember(
  organizationId: string,
  member: { userId: string; role: { key: string; level: number } | null },
  actorId: string,
  selfMay = true,
): Promise<void> {
  if (selfMay && member.userId === actorId) return;
  if (member.role) {
    const level = await resolveActorLevelIn(actorId, organizationId);
    assertOutranks({ level }, member.role.level, member.role.key);
  }
  if (organizationId === ROOT_ORGANIZATION_ID) {
    await assertOutranksEveryRoleOf(member.userId, actorId);
  }
}

export interface MemberChange {
  /** `null` is a member with no back-office role there, so presence decides. */
  roleId?: string | null;
  status?: MembershipStatus;
  /** `null` removes the end date, so presence decides. */
  expiresAt?: Date | null;
}

/**
 * Change what a member holds inside this organisation: the role, the status,
 * the end date — any of the three, in ONE write (F-299).
 *
 * They used to be three requests' worth of writes in a row, so a refusal of
 * the role left a suspension and a date standing behind an error. Every
 * refusal is now decided before anything is written, and the three values go
 * down in a single statement: a refusal of any leaves none.
 *
 * `roleId: null` is a member with no back-office role there — still in the
 * company, holding nothing. That is a real state, not an omission, so it is
 * expressible.
 *
 * Suspending or reactivating keeps the row, so reactivating restores the role
 * the person held, while removal forgets it. An end date narrows the EFFECTIVE
 * status without touching the declared one (#150), and it is a scheduled
 * lock-out of the company when it lands on the only administrator, so it is
 * refused at the moment it is scheduled.
 */
export async function updateMember(
  organizationId: string,
  userId: string,
  change: MemberChange,
  by: OrganizationActor,
): Promise<{ member: MemberView; before: { roleId: string | null } }> {
  const actorId = by.id;
  const existing = await memberOrThrow(organizationId, userId);
  const { roleId, status, expiresAt } = change;

  // `select: { id: true }` is what this used to read, and it is why the
  // endpoint was an escalation (#978): the query proved the role existed and
  // returned nothing an authorisation could be decided from, so an
  // organisation administrator could name `developer` and be one.
  const role = roleId
    ? await prisma.role.findUnique({
        where: { id: roleId },
        select: {
          id: true,
          key: true,
          level: true,
          capabilities: { select: { capability: true } },
        },
      })
    : null;
  if (roleId && !role) throw new NotFoundError({ messageKey: "role.not_found" });

  // Status and end date are acts on the member: the rank `assertMayActOnMember`
  // asks. A member's own END DATE is not theirs to move (`selfMay: false`).
  if (status !== undefined) {
    await assertMayActOnMember(organizationId, { userId, role: existing.role }, actorId);
  }
  if (expiresAt !== undefined) {
    await assertMayActOnMember(organizationId, { userId, role: existing.role }, actorId, false);
  }

  if (roleId !== undefined) {
    // The same two directions `setUserRoles` has guarded since T33.1d, for the
    // same reasons. Granting a role above the actor is the obvious escalation;
    // taking one AWAY is the quiet one — stripping the organisation's only
    // super-admin leaves the level-40 operator as the most powerful account in
    // the company. A membership is an assignment, so it owes both.
    //
    // Resolved after the lookups, so that an unknown role is still a 404
    // rather than a 403: an actor who may not act on a role must not be able to
    // tell it apart from one that does not exist.
    const actor = await actorAuthorityIn(by, organizationId);
    if (role) {
      assertOutranks(actor, role.level, role.key);
      // The rank says whose role it may be; what the role carries must also be
      // the actor's to give (F-026, #249).
      if (role.key !== existing.role?.key) assertMayHandOutRole(actor, role);
    }
    if (existing.role && existing.role.key !== role?.key) {
      assertOutranks(actor, existing.role.level, existing.role.key);
    }
  }

  // Each of the three can take the organisation's last administrator away, and
  // the question is the same for all of them, so it is asked once for the
  // combined result (AC5).
  const stops = (status !== undefined && status !== "ACTIVE") || !!expiresAt;
  const changes = roleId !== undefined || status !== undefined || expiresAt !== undefined;
  const updated = await administratorFloorTransaction(async (tx) => {
    // The role's row first (#301): an edit of its capabilities holds it, so what
    // the new role grants is read as it will stand when this commits.
    if (roleId) await tx.$queryRaw`SELECT 1 FROM "roles" WHERE "id" = ${roleId} FOR KEY SHARE`;
    const losesRole =
      roleId !== undefined &&
      (roleId === null ||
        (await tx.role.count({
          where: {
            id: roleId,
            capabilities: { some: { capability: ORGANIZATION_ADMIN_CAPABILITY } },
          },
        })) === 0);
    // Under the organisation's lock, so a concurrent change to another
    // administrator is counted after it is written, not before (#250).
    if ((losesRole || stops) && (await administersOrganization(organizationId, userId, tx))) {
      await assertOrganizationKeepsAnAdmin(organizationId, userId, tx);
    }
    const row = await tx.membership.update({
      where: { userId_organizationId: { userId, organizationId } },
      data: {
        ...(roleId !== undefined ? { roleId } : {}),
        ...(status !== undefined ? { status } : {}),
        ...(expiresAt !== undefined ? { expiresAt } : {}),
      },
      select: MEMBER_SELECT,
    });
    // #182 C8: with the change, for a module that holds work by membership.
    if (changes) await emit(tx, MEMBERSHIP_CHANGED, { organizationId, userId });
    return row;
  });
  await invalidateUser(userId);
  // #181 B2: a suspension, an end date or a role taken away may close `/admin`;
  // lifting a suspension or giving a role may open it.
  if (roleId !== undefined || status !== undefined || expiresAt !== undefined) {
    await reconsiderAdminReach(
      userId,
      status === "SUSPENDED" ? "membership_suspended" : "membership_changed",
      { organizationId, actorId },
    );
  }

  if (roleId !== undefined) {
    await notify(
      "organization.role_changed",
      {
        organizationName: await organizationName(organizationId),
        roleName: updated.role?.key ?? "—",
      },
      {
        user: contactAddressOf(existing.user),
        dedupeKey: `org-role-${organizationId}-${userId}-${Date.now()}`,
      },
    );
  }
  if (status === "SUSPENDED") {
    await notify(
      "organization.membership_suspended",
      { organizationName: await organizationName(organizationId) },
      {
        user: contactAddressOf(existing.user),
        dedupeKey: `org-suspend-${organizationId}-${userId}-${Date.now()}`,
      },
    );
  }
  return { member: toView(updated), before: { roleId: existing.roleId } };
}

/**
 * Remove somebody from an organisation.
 *
 * Refused for the root organisation: T33.4b resolves an acting context from
 * memberships and every account is enrolled in root by a database trigger, so
 * removing a root membership would lock the person out of the whole instance —
 * and the trigger would put it back on their next account write anyway.
 * Suspension is the expressible act there.
 */
export async function removeMember(
  organizationId: string,
  userId: string,
  actorId: string,
): Promise<{ removed: true }> {
  const existing = await memberOrThrow(organizationId, userId);
  await assertMayActOnMember(organizationId, { userId, role: existing.role }, actorId);
  const organization = await prisma.organization.findUniqueOrThrow({
    where: { id: organizationId },
    select: { name: true, isRoot: true },
  });
  if (organization.isRoot) {
    throw new ConflictError({ messageKey: "organization.cannot_leave_root" });
  }
  await administratorFloorTransaction(async (tx) => {
    if (await administersOrganization(organizationId, userId, tx)) {
      await assertOrganizationKeepsAnAdmin(organizationId, userId, tx);
    }
    // Their places on the organisation's teams go with the membership (#181): a
    // department row stands only on a membership, and one left behind would be
    // restored by a later invitation the inviter knew nothing about.
    await deleteDepartmentMembershipsIn(organizationId, userId, tx);
    await tx.membership.delete({
      where: { userId_organizationId: { userId, organizationId } },
    });
    // #182 C8: with the removal, for a module that holds work by membership.
    await emit(tx, MEMBERSHIP_CHANGED, { organizationId, userId });
  });
  await invalidateUser(userId);
  await reconsiderAdminReach(userId, "membership_removed", { organizationId, actorId });

  await notify(
    "organization.membership_removed",
    { organizationName: organization.name },
    {
      user: contactAddressOf(existing.user),
      dedupeKey: `org-remove-${organizationId}-${userId}-${Date.now()}`,
    },
  );
  return { removed: true };
}

async function organizationName(organizationId: string): Promise<string> {
  const row = await prisma.organization.findUnique({
    where: { id: organizationId },
    select: { name: true },
  });
  return row?.name ?? "";
}

export interface AssignableRole {
  id: string;
  key: string;
  name: string;
  description: string | null;
  label: string;
  labelKey: string | null;
  localizedDescription: string | null;
  level: number;
  isSystem: boolean;
}

/**
 * The roles this operator may give a member or an invitation here (#349): those
 * the two writes accept from them, asked with the writes' own rule. A manager of
 * members does not hold `roles.list`, and that list would offer them roles the
 * write then refuses.
 */
export async function listAssignableRoles(
  organizationId: string,
  by: OrganizationActor,
  query: { page: number; pageSize: number },
) {
  const [actor, roles] = await Promise.all([
    actorAuthorityIn(by, organizationId),
    prisma.role.findMany({
      select: {
        id: true,
        key: true,
        name: true,
        description: true,
        level: true,
        isSystem: true,
        capabilities: { select: { capability: true } },
      },
      orderBy: [{ sortOrder: "asc" }, { key: "asc" }],
    }),
  ]);
  const offered = roles.filter((role) => mayGiveRole(actor, role));
  const start = (query.page - 1) * query.pageSize;
  return {
    roles: offered
      .slice(start, start + query.pageSize)
      .map(({ capabilities: _capabilities, ...role }): AssignableRole => ({
        ...role,
        ...roleLabel(role),
        localizedDescription: roleDescriptionLabel(role),
      })),
    total: offered.length,
    page: query.page,
    pageSize: query.pageSize,
  };
}
