import { prisma } from "../../database/prisma.js";

/**
 * A requester's conversations, across every organisation, with the public
 * messages of each (#182): what their copy of their data shows. Deliberately
 * unscoped: it answers the person, not an operator, and a person's
 * conversations are theirs in whichever organisation they were held.
 */
export function findConversationsOfRequester(userId: string) {
  return prisma.helpdeskConversation.findMany({
    where: { requesterUserId: userId },
    orderBy: { createdAt: "asc" },
    include: {
      messages: {
        where: { visibility: "PUBLIC", kind: "TEXT" },
        orderBy: { seq: "asc" },
        select: { authorType: true, body: true, createdAt: true },
      },
      ticket: { select: { number: true, subject: true, status: true } },
    },
  });
}
