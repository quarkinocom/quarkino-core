import { prisma } from "../../database/prisma.js";
import { liveGrantFilter } from "../../services/authz/grant-expiry.js";

/**
 * The read side of database-backed roles (M33 T33.1b).
 *
 * One query answers "what may this user do": their role assignments, with each
 * role's grants. An admin holding no role resolves to nothing — there is no
 * second source to fall back to (#537).
 *
 * Since #150 an assignment may carry an end date, and this read is the first
 * place it has to hold: an expired assignment is not loaded at all, so nothing
 * downstream has to remember to check. `includeExpired` exists for the two
 * callers that administer or explain grants rather than act on them — a panel
 * showing "expired last Tuesday" needs the row the resolver refuses to see.
 */

export interface UserGrantsRow {
  roleAssignments: {
    expiresAt: Date | null;
    role: { id: string; capabilities: { capability: string; scope: string | null }[] };
  }[];
}

export function loadUserGrants(
  userId: string,
  options: { includeExpired?: boolean; now?: Date } = {},
): Promise<UserGrantsRow | null> {
  return prisma.user.findUnique({
    where: { id: userId },
    select: {
      roleAssignments: {
        where: options.includeExpired ? {} : liveGrantFilter(options.now),
        select: {
          expiresAt: true,
          role: {
            select: { id: true, capabilities: { select: { capability: true, scope: true } } },
          },
        },
      },
    },
  });
}

/**
 * Everyone holding a given role — the set whose cached answer a role edit
 * invalidates.
 *
 * Deliberately NOT filtered by expiry. This is the invalidation list, and an
 * expired holder may still have a warm cache entry: skipping them would leave
 * exactly the stale answer the bust exists to remove.
 */
/** Which of these role ids are real. Postgres cannot constrain an array element. */
export async function existingRoleIds(ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await prisma.role.findMany({
    where: { id: { in: [...ids] } },
    select: { id: true },
  });
  return new Set(rows.map((r) => r.id));
}

/**
 * The roles a person actually holds RIGHT NOW.
 *
 * Filtered by `liveGrantFilter()` (#150): an expired assignment is not a role,
 * and profile-field visibility asks this question — a field a contractor was
 * asked for while their grant lasted must stop being asked the moment it does
 * not.
 */
export async function liveRoleIdsForUser(userId: string): Promise<Set<string>> {
  const rows = await prisma.roleAssignment.findMany({
    where: { userId, ...liveGrantFilter() },
    select: { roleId: true },
  });
  return new Set(rows.map((r) => r.roleId));
}

export async function userIdsWithRole(roleId: string): Promise<string[]> {
  const rows = await prisma.roleAssignment.findMany({
    where: { roleId },
    select: { userId: true },
  });
  return rows.map((r) => r.userId);
}
