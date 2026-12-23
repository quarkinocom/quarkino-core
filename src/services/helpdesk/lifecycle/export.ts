import { findConversationsOfRequester } from "../../../repositories/helpdesk/conversation.repository.js";
import { defineExportSectionBuilder } from "../../../modules/kernel/public/accounts.js";

const iso = (value: Date | null): string | null => value?.toISOString() ?? null;

/**
 * The `support` section of a person's copy (#182): each conversation they
 * opened with an organisation's helpdesk, and its PUBLIC thread. An internal
 * note is the organisation's working note about them and is not part of their
 * copy (D-011, the maintainer's decision); nor is who answered, which would put
 * an operator's identity in it.
 */
export const helpdeskSupportSection = defineExportSectionBuilder({
  section: "support",
  description: "The person's helpdesk conversations and their public messages; never a note.",
  async build(subject) {
    const conversations = await findConversationsOfRequester(subject.id);
    return conversations.map((conversation) => ({
      organization: { id: conversation.organizationId },
      channel: conversation.channel,
      requesterName: conversation.requesterName,
      requesterEmail: conversation.requesterEmail,
      requesterPhone: conversation.requesterPhone,
      isOpen: conversation.isOpen,
      openedAt: iso(conversation.createdAt),
      closedAt: iso(conversation.closedAt),
      ticket: conversation.ticket
        ? {
            number: conversation.ticket.number,
            subject: conversation.ticket.subject,
            status: conversation.ticket.status,
          }
        : null,
      messages: conversation.messages.map((message) => ({
        from: message.authorType === "REQUESTER" ? "you" : "support",
        body: message.body,
        at: iso(message.createdAt),
      })),
    }));
  },
});
