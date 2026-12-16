import type { Prisma } from "../../generated/prisma/client.js";

/**
 * Whether any of these accounts holds a role: an operator's account, by
 * whichever of the two ways it is one.
 *
 * `User.role` other than CUSTOMER is the panel's door. A role ASSIGNMENT is
 * what the door opens on, and it outlives the door: demotion sets the column
 * back to CUSTOMER and keeps the grants (#817), so an account can be a
 * customer by its column and a super-admin again the day it is promoted. Both
 * are read, and an assignment counts whether or not it is live today: this
 * answers "has this account ever been given the keys and not had them taken
 * back", which is what the callers must not get wrong in the permissive
 * direction.
 *
 * One predicate for the acts that are for customers only (M81): a merge
 * refuses such an account on either side (T81.12, `absorb.ts`, where this was
 * written), and a session hand-off is not issued for one nor exchanged for
 * one (the M81 review's A5, `identity/handoff.ts`). Two predicates would agree
 * until the day a third way of holding a role was added to one of them. Its
 * form as a query, for a caller that reads accounts by the page, is
 * `holdsNoRole` below; a test holds the two to the same answer.
 *
 * A role held only through a membership of an organisation is not counted, as
 * in the rank rule (`assertOutranksEveryRoleOf`).
 */
export async function holdsARole(
  client: Pick<Prisma.TransactionClient, "roleAssignment">,
  accounts: ReadonlyArray<{ readonly id: string; readonly role: string }>,
): Promise<boolean> {
  if (accounts.some((account) => account.role !== "CUSTOMER")) return true;
  const assigned = await client.roleAssignment.count({
    where: { userId: { in: accounts.map((account) => account.id) } },
  });
  return assigned > 0;
}

/**
 * The same rule as a query: the accounts that hold no role (the M81 review's
 * Q7). An audience counts and pages accounts in the database, a page at a
 * time, and cannot ask `holdsARole` of each one; this is the predicate it
 * hands the query instead, written beside the function so the two are changed
 * together. A role column other than CUSTOMER, or any assignment, expired or
 * not, takes an account out, as it makes `holdsARole` answer true.
 *
 * Read by the kernel's broadcast audiences (`audiences.ts`): an announcement to
 * "every account" is to customers, and an operator's account is not one.
 */
export function holdsNoRole(): Prisma.UserWhereInput {
  return { role: "CUSTOMER", roleAssignments: { none: {} } };
}
