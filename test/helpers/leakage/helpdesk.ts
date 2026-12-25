import { prisma } from "../db.js";
import { uid, type RowFactoryKit } from "./kit.js";

/**
 * One row of each of the helpdesk module's organisation-scoped tables (#182,
 * #183). Its messages, read states and participants are scoped through their
 * conversation, so the conversation is the row the matrix needs for them; the
 * ticket, the counter, a chat session, a widget, a visitor and an agent profile
 * carry their own organisation.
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
  HelpdeskChatSession: async (organizationId, _side, parents) => {
    const conversation = await prisma.helpdeskConversation.create({
      data: { organizationId, channel: "widget", requesterUserId: parents.userId },
    });
    return prisma.helpdeskChatSession.create({
      data: { organizationId, conversationId: conversation.id, firstSeq: 1 },
    });
  },
  HelpdeskWidget: (organizationId) =>
    prisma.helpdeskWidget.create({
      data: { organizationId, key: `hw_${uid()}${uid()}`, name: "Site" },
    }),
  HelpdeskVisitor: (organizationId) =>
    prisma.helpdeskVisitor.create({ data: { organizationId, tokenHash: `t-${uid()}${uid()}` } }),
  // A ban of one visitor, held to its organisation by the two-column key (#183 D9).
  HelpdeskBan: async (organizationId) => {
    const visitor = await prisma.helpdeskVisitor.create({
      data: { organizationId, tokenHash: `t-${uid()}${uid()}` },
    });
    return prisma.helpdeskBan.create({ data: { organizationId, visitorId: visitor.id } });
  },
  // A guest's link to their conversation, held to its organisation by the two-column key (#182 C6).
  HelpdeskGuestLink: async (organizationId) => {
    const conversation = await prisma.helpdeskConversation.create({
      data: { organizationId, channel: "portal", requesterEmail: `g-${uid()}@x.com` },
    });
    return prisma.helpdeskGuestLink.create({
      data: {
        organizationId,
        conversationId: conversation.id,
        tokenHash: `h-${uid()}${uid()}`,
        email: `g-${uid()}@x.com`,
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
  },
  HelpdeskAgentProfile: (organizationId, _side, parents) =>
    prisma.helpdeskAgentProfile.create({ data: { organizationId, userId: parents.userId } }),
  // How a department routes its queue, keyed by the department and its organisation (#182 C8).
  HelpdeskDepartmentSettings: async (organizationId) => {
    const department = await prisma.department.create({
      data: { organizationId, key: `d_${uid()}`, name: { en: "Team" } },
    });
    return prisma.helpdeskDepartmentSettings.create({
      data: { organizationId, departmentId: department.id, routingStrategy: "round_robin" },
    });
  },
  // A shared canned reply of the organisation (#182 C11).
  HelpdeskCannedReply: (organizationId) =>
    prisma.helpdeskCannedReply.create({
      data: {
        organizationId,
        shortcut: `s${uid()}`.slice(0, 32).toLowerCase(),
        title: "Leakage",
        body: { en: "Hi" },
      },
    }),
};
