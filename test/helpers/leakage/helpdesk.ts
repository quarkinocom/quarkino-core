import { prisma } from "../db.js";
import { uid, type RowFactoryKit } from "./kit.js";

/**
 * One row of each of the helpdesk module's organisation-scoped tables (#182).
 * Its messages, read states and participants are scoped through their
 * conversation, so the conversation is the row the matrix needs.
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
};
