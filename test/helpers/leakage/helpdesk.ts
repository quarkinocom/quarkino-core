import { prisma } from "../db.js";
import { uid, type RowFactoryKit } from "./kit.js";

/**
 * One row of each of the helpdesk module's organisation-scoped tables (#182).
 * Its messages, read states and participants are scoped through their
 * conversation, so the conversation is the row the matrix needs; the ticket
 * and the counter carry the organisation themselves.
 */
export const HELPDESK_ROW_FACTORIES: RowFactoryKit = {
  HelpdeskConversation: (organizationId, _side, parents) =>
    prisma.helpdeskConversation.create({
      data: {
        organizationId,
        channel: "form",
        requesterUserId: parents.userId,
        requesterEmail: `r-${uid()}@x.com`,
      },
    }),
  // A ticket is keyed by its conversation and carries the organisation copied (#182 C4).
  HelpdeskTicket: async (organizationId, _side, parents) => {
    const conversation = await prisma.helpdeskConversation.create({
      data: {
        organizationId,
        channel: "form",
        requesterUserId: parents.userId,
        requesterEmail: `r-${uid()}@x.com`,
      },
    });
    return prisma.helpdeskTicket.create({
      data: { conversationId: conversation.id, organizationId, number: 1, subject: "Leakage" },
    });
  },
  // One row per organisation, keyed by it.
  HelpdeskCounter: (organizationId) =>
    prisma.helpdeskCounter.create({ data: { organizationId, nextNumber: 2 } }),
};
