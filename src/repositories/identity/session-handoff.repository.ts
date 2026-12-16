import { prisma } from "../../database/prisma.js";

/** Hand-off codes (M81 T81.11). Only the hash of a code is ever written. */

export function createSessionHandoff(data: { userId: string; codeHash: string; expiresAt: Date }) {
  return prisma.sessionHandoff.create({ data });
}

/**
 * Spend a code: the one statement that decides who is given the session.
 *
 * Unspent and not lapsed are in the `where`, so a second exchange of the same
 * code updates nothing and is answered as an unknown code is. Reading the row
 * first and writing it afterwards would let two exchanges both read it unspent.
 */
export async function spendSessionHandoff(
  codeHash: string,
  now: Date,
): Promise<{ id: string; userId: string } | null> {
  const spent = await prisma.sessionHandoff.updateMany({
    where: { codeHash, usedAt: null, expiresAt: { gt: now } },
    data: { usedAt: now },
  });
  if (spent.count !== 1) return null;
  return prisma.sessionHandoff.findUnique({
    where: { codeHash },
    select: { id: true, userId: true },
  });
}
