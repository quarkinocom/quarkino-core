import { prisma } from "../../database/prisma.js";
import type { OperatorScope } from "../../services/helpdesk/core/operator-scope.js";
import { conversationWhere } from "../../services/helpdesk/core/visibility.js";
import { guestConversationIdsByAddress } from "./lifecycle.repository.js";

/**
 * A requester's conversations, across every organisation, with the public
 * messages of each (#182): what their copy of their data shows. Deliberately
 * unscoped: it answers the person, not an operator, and a person's
 * conversations are theirs in whichever organisation they were held.
 *
 * With `guestAddress`, an address the account PROVED (#182 C12, F-089), also
 * the conversations a guest opened with it and no account: a guest's ticket, a
 * form's. Matched case-blind, as the erasure matches them.
 */
export async function findConversationsOfRequester(
  userId: string,
  guestAddress: string | null = null,
) {
  const guest = guestAddress ? await guestConversationIdsByAddress(prisma, guestAddress) : [];
  return prisma.helpdeskConversation.findMany({
    where: {
      OR: [{ requesterUserId: userId }, ...(guest.length > 0 ? [{ id: { in: guest } }] : [])],
    },
    orderBy: { createdAt: "asc" },
    include: {
      // The public thread only: a note is the organisation's working note about
      // the person, never in their copy (D-011, the maintainer's decision).
      messages: {
        where: { visibility: "PUBLIC", kind: "TEXT" },
        orderBy: { seq: "asc" },
        select: { id: true, authorType: true, body: true, createdAt: true },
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
          ratingUp: true,
          ratingComment: true,
          ratedAt: true,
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
