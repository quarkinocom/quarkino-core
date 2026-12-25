import type { FastifyBaseLogger } from "fastify";
import { findVisibleConversation } from "../../../repositories/helpdesk/conversation.repository.js";
import { findNoticeConversation } from "../../../repositories/helpdesk/notify.repository.js";
import { AuditAction, recordAudit } from "../../audit/audit.service.js";
import { notify } from "../../notifications/notify.js";
import {
  ForbiddenError,
  NotFoundError,
  ServiceUnavailableError,
  ValidationError,
} from "../../../utils/app-error.js";
import type { OperatorScope } from "../core/operator-scope.js";
import { TICKET_RECEIVED_EVENT } from "./events.js";
import { mintPendingGuestLink, settleGuestLink } from "./guest-link.service.js";

/**
 * An operator sends a guest a new link to their ticket (#182 C11; the route
 * `POST /admin/helpdesk/tickets/{conversationId}/guest-link`, D-011 §9.1,
 * over C6's links, `guest-link.service.ts`).
 *
 * - The conversation is found only through the operator's scope
 *   (`findVisibleConversation`); outside it is 404
 *   `helpdesk.conversation_not_found`, as a missing one. Another
 *   organisation's (an overseer's `@all_orgs` reach) is 403
 *   `helpdesk.cross_organization_write`, as every desk write is.
 * - Only a guest's ticket has a link: one an account requested (it signs in),
 *   or one with no address or no ticket, is 422 `helpdesk.not_a_guest_ticket`.
 * - The link goes by email to the address the conversation holds, never one
 *   a request names, in C6's acknowledgement (`helpdesk.ticket_received`).
 * - **Settled after the send**, as C10's answer email is: the new link is
 *   minted with nothing revoked; an email the instance accepted ends every
 *   older link, and one it did not (the requester's tickets switched off, no
 *   email channel, a refused send) takes only its own new link with it, so
 *   the link the guest holds keeps working and the answer is 503
 *   `helpdesk.guest_link_not_sent`.
 * - Audited (`helpdesk.guest_link.reissued`), with the new link's expiry and
 *   never its token, which exists in the email alone.
 */
export async function reissueGuestLink(
  scope: OperatorScope,
  conversationId: string,
  logger?: FastifyBaseLogger,
  now: Date = new Date(),
): Promise<{ guestLink: { expiresAt: string } }> {
  const conversation = await findVisibleConversation(scope, conversationId);
  if (!conversation) throw new NotFoundError({ messageKey: "helpdesk.conversation_not_found" });
  if (conversation.organizationId !== scope.orgId) {
    throw new ForbiddenError({ messageKey: "helpdesk.cross_organization_write" });
  }
  const notAGuests = () =>
    new ValidationError(
      { conversationId: "helpdesk.not_a_guest_ticket" },
      { messageKey: "helpdesk.not_a_guest_ticket" },
    );
  if (conversation.requesterUserId) throw notAGuests();
  const link = await mintPendingGuestLink(conversation.id, now);
  // No address, or no ticket: nothing a link could open or be sent to.
  if (!link) throw notAGuests();

  // The ticket's number and subject, read by the id the door resolved.
  const ticket = (await findNoticeConversation(conversation.id))?.ticket;
  const outcome = await notify(
    TICKET_RECEIVED_EVENT,
    {
      ticketNumber: String(ticket?.number ?? ""),
      subject: ticket?.subject ?? "",
      ticketUrl: link.ticketUrl,
      linkDays: String(link.linkDays),
      conversationId: conversation.id,
      organizationId: conversation.organizationId,
    },
    {
      onlyKinds: ["email"],
      anonymous: {
        // The address is the conversation's, read here: never one a request posted.
        address: conversation.requesterEmail!,
        originType: "helpdesk_conversation",
        originId: conversation.id,
        ...(conversation.requesterLocale ? { locale: conversation.requesterLocale } : {}),
      },
    },
  );
  const delivered = outcome.accepted > 0;
  await settleGuestLink(link, delivered, now);
  if (!delivered) {
    throw new ServiceUnavailableError({ messageKey: "helpdesk.guest_link_not_sent" });
  }

  const expiresAt = new Date(now.getTime() + link.linkDays * 86_400_000).toISOString();
  await recordAudit(
    {
      actorId: scope.userId,
      action: AuditAction.HelpdeskGuestLinkReissued,
      targetType: "helpdesk_conversation",
      targetId: conversation.id,
      organizationId: conversation.organizationId,
      metadata: { linkId: link.linkId, expiresAt },
    },
    logger,
  );
  return { guestLink: { expiresAt } };
}
