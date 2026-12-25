import { prisma } from "../../database/prisma.js";
import { liveGrantFilter } from "../../services/authz/grant-expiry.js";
import { whereForOrg } from "../../services/authz/scope.js";

/**
 * The reads behind "who can take this?" (#183): the people who might work an
 * organisation's helpdesk, and their names.
 *
 * Who actually may is never decided here: these are a superset the service
 * narrows with the assignment's own test (`canWorkIn`), so the picker and the
 * refusal read one definition.
 */

/**
 * Everybody who could hold `helpdesk:work` in the organisation, and more: at
 * the instance's own organisation, whoever holds any role (a grant there comes
 * from the account's role assignments); elsewhere, whoever's membership there
 * carries a role. A customer, with no role, is never among them, so the set is
 * the organisation's operators, not its members.
 */
export async function findOperatorCandidateIds(
  organizationId: string,
  atRoot: boolean,
): Promise<string[]> {
  if (atRoot) {
    const rows = await prisma.roleAssignment.findMany({
      where: liveGrantFilter(),
      select: { userId: true },
      distinct: ["userId"],
      orderBy: { userId: "asc" },
    });
    return rows.map((row) => row.userId);
  }
  const rows = await prisma.membership.findMany({
    where: { ...whereForOrg("own_org", organizationId), roleId: { not: null } },
    select: { userId: true },
    orderBy: { userId: "asc" },
  });
  return rows.map((row) => row.userId);
}

/** The names of these accounts, and nothing else of them: no address, no phone. */
export async function findOperatorNames(
  userIds: readonly string[],
): Promise<Map<string, { firstName: string | null; lastName: string | null }>> {
  if (userIds.length === 0) return new Map();
  const rows = await prisma.user.findMany({
    where: { id: { in: [...userIds] } },
    select: { id: true, firstName: true, lastName: true },
  });
  return new Map(rows.map((r) => [r.id, { firstName: r.firstName, lastName: r.lastName }]));
}

/** Whether the department is the organisation's (active or not). */
export async function departmentOfOrganization(
  organizationId: string,
  departmentId: string,
): Promise<boolean> {
  const row = await prisma.department.findFirst({
    where: { id: departmentId, ...whereForOrg("own_org", organizationId) },
    select: { id: true },
  });
  return row !== null;
}
