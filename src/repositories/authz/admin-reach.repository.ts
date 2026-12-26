import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { captureChange } from "../../services/history/capture.js";
import { liveGrantFilter } from "../../services/authz/grant-expiry.js";

/**
 * What decides whether an account reaches the back office (#181 B2, D-011 O2).
 *
 * `User.role = ADMIN` is a door, not a grant: what an operator may do is read
 * from their root role assignments and their memberships, request by request.
 * These are the reads that decide whether the door should be open at all.
 */

/** Whether the account holds a root role assignment that is still in force. */
export async function holdsLiveRootRole(userId: string, now: Date = new Date()): Promise<boolean> {
  return (await prisma.roleAssignment.count({ where: { userId, ...liveGrantFilter(now) } })) > 0;
}

/**
 * The organisations, other than root, where the account holds a membership that
 * reaches the back office: active, unexpired, in an active organisation, with a
 * role that grants at least one capability.
 */
export async function findReachingMemberships(
  userId: string,
  now: Date = new Date(),
): Promise<string[]> {
  const rows = await prisma.membership.findMany({
    where: {
      userId,
      status: "ACTIVE",
      ...liveGrantFilter(now),
      organization: { isRoot: false, status: "ACTIVE" },
      role: { capabilities: { some: {} } },
    },
    select: { organizationId: true },
    orderBy: { organizationId: "asc" },
  });
  return rows.map((row) => row.organizationId);
}

/** The active accounts whose membership of this organisation reaches the back office. */
export function findOperatorsOfOrganization(organizationId: string, now: Date = new Date()) {
  return prisma.user.findMany({
    where: {
      role: "ADMIN",
      status: "ACTIVE",
      deletedAt: null,
      memberships: {
        some: {
          organizationId,
          status: "ACTIVE",
          ...liveGrantFilter(now),
          organization: { status: "ACTIVE" },
          role: { capabilities: { some: {} } },
        },
      },
    },
    select: { id: true, email: true, phone: true },
    orderBy: { id: "asc" },
  });
}

/**
 * The active operators who hold any role at the root or in this organisation, by
 * name: who might work a row of it. What each may do there is the caller's
 * question.
 */
export async function findOperatorCandidates(
  organizationId: string,
  now: Date = new Date(),
): Promise<string[]> {
  const rows = await prisma.user.findMany({
    where: {
      role: "ADMIN",
      status: "ACTIVE",
      deletedAt: null,
      OR: [
        { roleAssignments: { some: liveGrantFilter(now) } },
        {
          memberships: {
            some: {
              organizationId,
              status: "ACTIVE",
              ...liveGrantFilter(now),
              role: { capabilities: { some: {} } },
            },
          },
        },
      ],
    },
    select: { id: true },
    orderBy: [{ firstName: "asc" }, { lastName: "asc" }, { id: "asc" }],
  });
  return rows.map((row) => row.id);
}

/** The customers whose membership of this organisation would reach the back office. */
export async function findMembersWithoutTheDoor(
  organizationId: string,
  now: Date = new Date(),
): Promise<string[]> {
  const rows = await prisma.membership.findMany({
    where: {
      organizationId,
      status: "ACTIVE",
      ...liveGrantFilter(now),
      organization: { isRoot: false, status: "ACTIVE" },
      role: { capabilities: { some: {} } },
      user: { role: "CUSTOMER", deletedAt: null },
    },
    select: { userId: true },
    orderBy: { userId: "asc" },
  });
  return rows.map((row) => row.userId);
}

/** Whether this role grants at least one capability. */
export async function roleGrantsAnything(
  roleId: string,
  client: Pick<Prisma.TransactionClient, "roleCapability"> = prisma,
): Promise<boolean> {
  return (await client.roleCapability.count({ where: { roleId } })) > 0;
}

/**
 * Open the back-office door for an account, in the caller's transaction.
 *
 * False when it was open already, or the account is gone: only a change is
 * recorded, in the account's history as any privilege change is.
 */
export async function openAdminDoor(
  tx: Prisma.TransactionClient,
  userId: string,
): Promise<boolean> {
  const before = await tx.user.findFirst({ where: { id: userId, deletedAt: null } });
  if (!before || before.role === "ADMIN") return false;
  // Conditional (idiom A): a second acceptance racing this one finds the door
  // open and records nothing, so one change is one history row and one audit.
  const now = new Date();
  const { count } = await tx.user.updateMany({
    where: { id: userId, role: "CUSTOMER", deletedAt: null },
    data: { role: "ADMIN", adminReachSince: now },
  });
  if (count === 0) return false;
  await captureChange(tx, "user", {
    before,
    after: { ...before, role: "ADMIN", adminReachSince: now },
  });
  return true;
}

/** The same, in a transaction of its own. */
export function openAdminDoorAlone(userId: string): Promise<boolean> {
  return prisma.$transaction((tx) => openAdminDoor(tx, userId));
}

/**
 * Close the door reach opened, and only that.
 *
 * Conditional on `adminReachSince`: an administrator an operator made, or one
 * whose door reach did not open, is not touched. Nothing else on the account
 * changes, a customer's own password above all (M81 T81.14); that is why this
 * is not `demoteAdminIfAllowed`, which clears it. False when there was nothing
 * of reach's to close.
 */
export function closeAdminDoor(userId: string): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const before = await tx.user.findFirst({ where: { id: userId, deletedAt: null } });
    if (!before || before.role !== "ADMIN" || before.adminReachSince === null) return false;
    const { count } = await tx.user.updateMany({
      where: { id: userId, role: "ADMIN", adminReachSince: { not: null }, deletedAt: null },
      data: { role: "CUSTOMER", adminReachSince: null },
    });
    if (count === 0) return false;
    await captureChange(tx, "user", {
      before,
      after: { ...before, role: "CUSTOMER", adminReachSince: null },
    });
    return true;
  });
}

/** The account's role, or null when it is gone. */
export async function findAccountRole(userId: string) {
  return (
    (
      await prisma.user.findFirst({
        where: { id: userId, deletedAt: null },
        select: { role: true },
      })
    )?.role ?? null
  );
}
