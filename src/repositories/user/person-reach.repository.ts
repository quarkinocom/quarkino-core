import type { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../database/prisma.js";

/** Whether this live account meets the condition (`person-reach.ts`). */
export async function findPersonIn(
  userId: string,
  where: Prisma.UserWhereInput,
): Promise<{ id: string } | null> {
  return prisma.user.findFirst({
    where: { AND: [{ id: userId, deletedAt: null }, where] },
    select: { id: true },
  });
}

/** An organisation made this account: its operators see who they brought in. */
export async function recordIntroduction(
  client: Pick<Prisma.TransactionClient, "personIntroduction">,
  input: { userId: string; organizationId: string; introducedById: string },
): Promise<void> {
  await client.personIntroduction.create({ data: input });
}
