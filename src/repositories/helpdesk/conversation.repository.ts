import { prisma } from "../../database/prisma.js";
import type { OperatorScope } from "../../services/helpdesk/core/operator-scope.js";
import { conversationWhere } from "../../services/helpdesk/core/visibility.js";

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

      // Its live episodes (#183): when it was waited on, served and ended. Never
      // who served it, which would put an operator's identity in the copy.
      chatSessions: {
        orderBy: { createdAt: "asc" },
        select: {
          state: true,
          queuedAt: true,
          acceptedAt: true,
          endedAt: true,
          endedBy: true,
          pageUrl: true,
        },
      },
    },
  });
}

/**
 * One conversation, if this operator may see it (#182 C2); `null` when it does
 * not exist and when it is outside their scope alike, so the caller answers the
 * same 404 `helpdesk.conversation_not_found` for both and a probe learns
 * nothing about another team's or another organisation's conversations.
 */
export function findVisibleConversation(scope: OperatorScope, id: string) {
  return prisma.helpdeskConversation.findFirst({
    where: { AND: [{ id }, conversationWhere(scope)] },
  });
}
