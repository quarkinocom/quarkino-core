import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";

/**
 * A person's contact numbers (M54 T54.1).
 *
 * Written beside `address.repository.ts` and following it in every respect but
 * one: the primary swap is a single statement here, and the reason is in
 * {@link setPrimaryPhone}.
 */

export interface UserPhoneCreateData {
  number: string;
  label?: string | null;
  isPrimary?: boolean;
}

export type UserPhoneUpdateData = Partial<UserPhoneCreateData>;

/**
 * One page of this person's numbers, primary first.
 *
 * Paginated on `findAddressesForUserPage`'s shape and for its reason: nothing
 * bounds how many numbers an account accumulates, and a list view whose size is
 * decided by its own rows is the case the M25 contract exists for.
 */
export async function findPhonesForUserPage(
  userId: string,
  {
    skip,
    take,
    filter,
    orderBy,
  }: {
    skip: number;
    take: number;
    filter?: Prisma.UserPhoneWhereInput;
    orderBy?: Prisma.UserPhoneOrderByWithRelationInput[];
  },
) {
  const where = { ...(filter ?? {}), userId };
  const [rows, total] = await prisma.$transaction([
    prisma.userPhone.findMany({
      where,
      orderBy: orderBy ?? [{ isPrimary: "desc" }, { createdAt: "asc" }],
      skip,
      take,
    }),
    prisma.userPhone.count({ where }),
  ]);
  return { rows, total };
}

/** Scoped lookup — the `userId` guard IS the ownership check, as it is for addresses. */
export function findPhoneForUser(id: string, userId: string) {
  return prisma.userPhone.findFirst({ where: { id, userId } });
}

/** Is this number already on this person's list? Used to answer with a specific error, not a 500. */
export function findPhoneByNumber(userId: string, number: string) {
  return prisma.userPhone.findUnique({ where: { userId_number: { userId, number } } });
}

export function countPhonesForUser(userId: string) {
  return prisma.userPhone.count({ where: { userId } });
}

/**
 * Set exactly one of this person's numbers primary, in ONE statement.
 *
 * ## Why not the two-write transaction the address book uses
 *
 * `setDefaultAddress` clears the old default and then sets the new one, inside a
 * transaction. That is correct and it is two statements, which under a
 * concurrent second call can interleave into a state where two rows are flagged
 * — the transaction serialises the pair against a *reader*, not against another
 * writer taking the same two steps in the other order.
 *
 * The flag here is DERIVABLE from the id, so the whole swap is one predicate:
 * every row of this person's gets `is_primary = (id = the chosen one)`. One
 * statement, so there is no window between clearing and setting, and the "at
 * most one primary" invariant is never briefly false even under concurrency.
 *
 * ## Why there is no partial unique index backing it
 *
 * `CREATE UNIQUE INDEX … WHERE is_primary` would state the invariant in the
 * database, which is where invariants belong. It is deliberately absent: a
 * non-deferrable unique index is checked as rows are updated rather than at
 * statement end, so this very swap can trip it depending on the order Postgres
 * happens to touch the rows — and Prisma cannot declare a constraint deferrable
 * in the schema. Stating the rule in one statement that cannot violate it is the
 * available honest answer; a constraint that fails at random is not.
 *
 * Returns the number of rows it touched, so a caller can tell "swapped" from
 * "this person has no such row" without a second read.
 */
export function setPrimaryPhone(id: string, userId: string): Promise<number> {
  return prisma.$executeRaw`
    UPDATE "user_phones"
       SET "is_primary" = ("id" = ${id}), "updated_at" = NOW()
     WHERE "user_id" = ${userId}
  `;
}

/**
 * Create a number, making it primary when it is the first one or when asked.
 *
 * The two writes are in a transaction and cannot be collapsed the way the swap
 * above can: the row does not exist yet, so there is no id to compare against.
 */
export function createPhone(userId: string, data: UserPhoneCreateData, makePrimary: boolean) {
  return prisma.$transaction(async (tx) => {
    const created = await tx.userPhone.create({
      data: {
        userId,
        number: data.number,
        label: data.label ?? null,
        isPrimary: makePrimary,
      },
    });
    if (makePrimary) {
      await tx.$executeRaw`
        UPDATE "user_phones"
           SET "is_primary" = false, "updated_at" = NOW()
         WHERE "user_id" = ${userId} AND "id" <> ${created.id}
      `;
    }
    return created;
  });
}

/** Ownership must be verified by the caller (`findPhoneForUser`) before this runs. */
export function updatePhone(id: string, data: UserPhoneUpdateData) {
  return prisma.userPhone.update({
    where: { id },
    data: {
      ...(data.number !== undefined ? { number: data.number } : {}),
      ...(data.label !== undefined ? { label: data.label } : {}),
    },
  });
}

/** How many rows it deleted: none when somebody else's delete got there first. */
export async function deletePhone(id: string): Promise<number> {
  const { count } = await prisma.userPhone.deleteMany({ where: { id } });
  return count;
}

/**
 * Promote the oldest remaining number after the primary one was deleted.
 *
 * The address book's own rule, for the same reason: a person with numbers on
 * file and none of them primary is a state nothing else in the system knows how
 * to read.
 */
export function promoteOldestPhoneToPrimary(userId: string) {
  return prisma.$transaction(async (tx) => {
    const oldest = await tx.userPhone.findFirst({
      where: { userId },
      orderBy: { createdAt: "asc" },
    });
    if (oldest) {
      await tx.userPhone.update({ where: { id: oldest.id }, data: { isPrimary: true } });
    }
    return oldest;
  });
}
