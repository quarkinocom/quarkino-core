import { prisma } from "../../database/prisma.js";

/**
 * A customer's own password, set, replaced or removed (M81 T81.14).
 *
 * One conditional write, and the condition is what the service decided on:
 * the account is still a customer's and still holds the hash (or the absence
 * of one) that was read. Two changes that both proved the old password are
 * decided one after the other, and an account promoted to an operator between
 * the read and the write is not written by a customer's route. False where
 * the row was no longer that.
 *
 * The hash and when it was set are one fact, stamped together here as in
 * `updateAdminCredentials`. A removal takes the earlier hashes with it: they
 * are hashes of passwords the account no longer has a use for.
 */
export async function writeCustomerPassword(
  userId: string,
  previousHash: string | null,
  passwordHash: string | null,
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.user.updateMany({
      where: { id: userId, role: "CUSTOMER", deletedAt: null, passwordHash: previousHash },
      data: {
        passwordHash,
        passwordChangedAt: passwordHash === null ? null : new Date(),
        passwordChangeRequired: false,
      },
    });
    if (count === 1 && passwordHash === null) {
      await tx.passwordHistory.deleteMany({ where: { userId } });
    }
    return count === 1;
  });
}
