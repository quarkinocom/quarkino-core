import { prisma } from "./db.js";

/**
 * Makes somebody one of an organisation's people (#222, D-013): an operator of
 * one organisation reaches nobody else. As the record of an account entered
 * there, which adds no order, ticket or membership for a test to count, and
 * which the kernel reads whatever modules the test composes.
 */
export async function makePersonOf(userId: string, organizationId: string): Promise<void> {
  await prisma.personIntroduction.create({
    // With an address of the organisation's own: it is never shown the account's.
    data: { userId, organizationId, introducedById: userId, email: `${userId}@entered.test` },
  });
}
