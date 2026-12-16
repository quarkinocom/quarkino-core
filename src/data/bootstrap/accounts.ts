import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { invalidateUser } from "../../services/authz/capability-resolver.js";
import { captureChanges } from "../../services/history/capture.js";

/**
 * A system role granted with no actor to rank (M71 T71.6, T71.8): what
 * bootstrap gives the first owner and the install tier, and what the recipe
 * engine gives a demo recipe's staff.
 *
 * Its own file, which nothing a request reaches may import
 * (`role-lookups.test.ts`): apart from `bootstrapInstance`, which syncs the
 * reference data of the modules it is told about and so reaches the list of
 * every first-party module (`deps:check`'s `rootReach`, M76 D76.4), and apart
 * from the recipe kinds, which the units contribute to every composition, the
 * app's included (M76 D76.9). The engine holds the grant and hands it to a
 * demonstration kind through the step's context.
 */

/**
 * Give each user the system role, for good. A grant they hold already stands;
 * one that lapses, or has lapsed, is made permanent: an owner whose
 * `super_admin` expires locks the instance with nobody able to grant it back.
 *
 * Inside the caller's transaction, which busts each user once it commits:
 * bootstrap's, or `grantSystemRolesNow`'s.
 */
export async function grantSystemRoles(
  tx: Prisma.TransactionClient,
  grants: ReadonlyArray<{ userId: string; roleKey: string }>,
): Promise<void> {
  const keys = [...new Set(grants.map((grant) => grant.roleKey))];
  const roles = await tx.role.findMany({
    where: { key: { in: keys }, isSystem: true },
    select: { id: true, key: true, level: true },
  });
  const idOf = new Map(roles.map((role) => [role.key, role.id]));
  const missing = keys.filter((key) => !idOf.has(key));
  if (missing.length > 0) {
    throw new Error(
      `The system role${missing.length === 1 ? "" : "s"} ${missing.join(", ")} ` +
        `${missing.length === 1 ? "is" : "are"} missing: the reference data did not sync.`,
    );
  }
  const wanted = grants.map(({ userId, roleKey }) => ({ userId, roleId: idOf.get(roleKey)! }));
  const held = await tx.roleAssignment.findMany({
    where: { OR: wanted },
    select: { userId: true, roleId: true, expiresAt: true },
  });
  const heldKeys = new Set(held.map((row) => `${row.userId}:${row.roleId}`));
  const fresh = wanted.filter((row) => !heldKeys.has(`${row.userId}:${row.roleId}`));
  const bounded = held.filter((row) => row.expiresAt !== null);
  for (const { userId, roleId } of bounded) {
    await tx.roleAssignment.update({
      where: { userId_roleId: { userId, roleId } },
      data: { expiresAt: null },
    });
  }
  if (fresh.length > 0) await tx.roleAssignment.createMany({ data: fresh });
  await captureChanges(tx, "role_assignment", [
    ...bounded.map((row) => ({ before: { ...row }, after: { ...row, expiresAt: null } })),
    ...fresh.map((row) => ({ before: null, after: { ...row, expiresAt: null } })),
  ]);
}

/**
 * `grantSystemRoles` outside bootstrap, in a transaction of its own, busting
 * each account once it commits: a demo recipe's account (M71 T71.8), which has
 * no actor to rank either. The recipe's ceiling on the role's level
 * (`src/recipes/role-ceiling.ts`) is the rank check, and the engine asks it
 * first.
 */
export async function grantSystemRolesNow(
  grants: ReadonlyArray<{ userId: string; roleKey: string }>,
): Promise<void> {
  await prisma.$transaction((tx) => grantSystemRoles(tx, grants));
  for (const userId of new Set(grants.map((grant) => grant.userId))) await invalidateUser(userId);
}
