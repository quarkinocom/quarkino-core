import type { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../database/prisma.js";
import { ConflictError } from "../../utils/app-error.js";
import { UNBOUNDED_GRANT } from "../authz/grant-expiry.js";
import { whereForOrg } from "../authz/scope.js";

/**
 * An organisation keeps an administrator (M33 T33.4c, #250, #301).
 *
 * The organisation's twin of the instance's floor (`assertFloorSurvives`). Who
 * administers an organisation is read from three tables, so an administrator
 * is lost by a write to any of them:
 *
 * - the **membership**: its role, status or end date changed, or it removed
 *   (`membership-admin.service.ts`);
 * - the **role** it names: deleted with its holders moved to another, or its
 *   `memberships:manage` taken out (`role-admin.service.ts`);
 * - the **account**: deactivated, erased or demoted
 *   (`user.repository.ts`).
 *
 * Each of those asks here, inside the transaction that writes. The rest do not
 * lose one: a merge refuses an account that holds a role, the expiry sweep
 * takes only dated memberships, which never counted, and `closeAdminDoor`
 * closes only for an account none of whose memberships may reach the back
 * office.
 *
 * ## 🔴 One order of locks, everywhere
 *
 * The instance's administrator lock (where the path takes it), then the row of
 * the role or the account, then the organisations' own locks, in ascending
 * order of id. The row lock freezes which organisations the write can reach: a
 * membership that names a role, or a new one of an account, waits for it. A
 * path that took them in another order could wait on one that waits on it.
 */

/** The capability that makes someone able to administer their own organisation. */
export const ORGANIZATION_ADMIN_CAPABILITY = "memberships:manage";

/** A membership that administers its organisation: undated, active, of a live operator. */
const ADMINISTERS = {
  status: "ACTIVE",
  ...UNBOUNDED_GRANT,
  user: { role: "ADMIN", status: "ACTIVE", deletedAt: null },
  role: { capabilities: { some: { capability: ORGANIZATION_ADMIN_CAPABILITY } } },
} satisfies Prisma.MembershipWhereInput;

/**
 * The organisations the rule protects from a write to a role or an account.
 *
 * Not root: a role held through a root membership grants nothing there, and
 * the instance has its own floor. Not an archived one: it is closed, nobody
 * acts in it, and archiving is how an organisation with one person in it is
 * let go so that their account can be erased.
 */
const PROTECTED = {
  organization: { isRoot: false, status: { not: "ARCHIVED" } },
} satisfies Prisma.MembershipWhereInput;

/**
 * How many people can currently administer this organisation.
 *
 * It counts as the instance's lock-out floor does: a LIVE account, actively a
 * member, holding a role that grants the administering capability. Counting
 * memberships instead would include suspended ones and deleted accounts, and
 * would answer "there is still an admin" about people who cannot sign in.
 *
 * **Only an undated membership counts** (#250), as the instance's own floor
 * counts only an undated grant (#150). An organisation whose other
 * administrator holds the role until Friday runs out of administrators on
 * Friday, and a count that included them called that change safe. Past its
 * end date a membership administers nothing (F-029); before it, it is not one
 * the organisation can rely on.
 */
export async function countOrganizationAdmins(
  organizationId: string,
  excludeUserId?: string,
  db: Prisma.TransactionClient = prisma,
): Promise<number> {
  return db.membership.count({
    where: {
      ...whereForOrg("own_org", organizationId),
      ...ADMINISTERS,
      ...(excludeUserId ? { userId: { not: excludeUserId } } : {}),
    },
  });
}

/**
 * #250: the count and the write that follows it are one step. Without it two
 * requests, each taking one of the last two administrators away, each counted
 * the other as staying, and both wrote. Per organisation, because the rule is
 * about one organisation's set; several are taken in ascending order of id, so
 * two writes that share organisations never wait on each other in a circle.
 */
export async function lockOrganizationAdministrators(
  tx: Prisma.TransactionClient,
  organizationIds: readonly string[],
): Promise<void> {
  for (const id of [...new Set(organizationIds)].sort()) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"organization:administrators:" + id}))`;
  }
}

export interface OrganizationRef {
  id: string;
  key: string;
  name: string;
}

/** Those of these organisations that have an administrator, `excludeUserId` not counted. */
async function administeredAmong(
  tx: Prisma.TransactionClient,
  organizationIds: readonly string[],
  excludeUserId?: string,
): Promise<OrganizationRef[]> {
  if (organizationIds.length === 0) return [];
  const rows = await tx.membership.findMany({
    where: {
      organizationId: { in: [...organizationIds] },
      ...ADMINISTERS,
      ...(excludeUserId ? { userId: { not: excludeUserId } } : {}),
    },
    distinct: ["organizationId"],
    orderBy: { organizationId: "asc" },
    select: { organization: { select: { id: true, key: true, name: true } } },
  });
  return rows.map((row) => row.organization);
}

/** How many organisations a refusal names; `total` says how many there are. */
const NAMED_AT_MOST = 20;

function refuseFor(lost: readonly OrganizationRef[]): never {
  throw new ConflictError({
    messageKey: "organization.would_leave_no_administrator",
    details: { organizations: lost.slice(0, NAMED_AT_MOST), total: lost.length },
  });
}

/**
 * Before a write to a role that takes administration from whoever holds it
 * inside an organisation: lock the role and every organisation it is held in,
 * and answer which of them have an administrator now.
 */
export async function lockOrganizationsOfRole(
  tx: Prisma.TransactionClient,
  roleId: string,
): Promise<OrganizationRef[]> {
  // Until this commits, no membership can start naming the role.
  await tx.$queryRaw`SELECT 1 FROM "roles" WHERE "id" = ${roleId} FOR UPDATE`;
  // A role that administers nothing has nobody to take away.
  const administers = await tx.roleCapability.count({
    where: { roleId, capability: ORGANIZATION_ADMIN_CAPABILITY },
  });
  if (administers === 0) return [];
  const held = await tx.membership.findMany({
    where: { roleId, ...PROTECTED },
    distinct: ["organizationId"],
    select: { organizationId: true },
  });
  const ids = held.map((row) => row.organizationId);
  await lockOrganizationAdministrators(tx, ids);
  return administeredAmong(tx, ids);
}

/**
 * After that write, in the same transaction: refuse it (409, and nothing of it
 * stands) if an organisation that had an administrator has none. After and not
 * before, as `assertFloorSurvives`: the state is counted, not simulated.
 */
export async function assertOrganizationsKeepAnAdmin(
  tx: Prisma.TransactionClient,
  before: readonly OrganizationRef[],
): Promise<void> {
  const still = new Set(
    (
      await administeredAmong(
        tx,
        before.map((organization) => organization.id),
      )
    ).map((organization) => organization.id),
  );
  const lost = before.filter((organization) => !still.has(organization.id));
  if (lost.length > 0) refuseFor(lost);
}

/**
 * Before an account is closed, erased or demoted: refuse it (409) while the
 * account is the last administrator of an organisation, naming each one.
 *
 * Decided before the write, so that an erasure refused here has scrubbed
 * nothing, and so that a preview asks the same question as the act.
 */
export async function assertNotLastOrganizationAdmin(
  tx: Prisma.TransactionClient,
  userId: string,
): Promise<void> {
  // Until this commits, the account can be given no new membership.
  await tx.$queryRaw`SELECT 1 FROM "users" WHERE "id" = ${userId} FOR UPDATE`;
  const memberships = await tx.membership.findMany({
    where: { userId, ...PROTECTED },
    select: { organizationId: true },
  });
  const ids = memberships.map((row) => row.organizationId);
  await lockOrganizationAdministrators(tx, ids);
  const before = await administeredAmong(tx, ids);
  const without = new Set((await administeredAmong(tx, ids, userId)).map((o) => o.id));
  const lost = before.filter((organization) => !without.has(organization.id));
  if (lost.length > 0) refuseFor(lost);
}
