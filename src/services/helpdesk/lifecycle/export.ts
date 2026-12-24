import { findConversationsOfRequester } from "../../../repositories/helpdesk/conversation.repository.js";
import {
  findAgentProfilesOfUser,
  findVisitorsOfUser,
} from "../../../repositories/helpdesk/chat.repository.js";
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
      // A summary of each live chat it held (#183): its times and how it ended.
      chats: conversation.chatSessions.map((session) => ({
        state: session.state,
        queuedAt: iso(session.queuedAt),
        acceptedAt: iso(session.acceptedAt),
        endedAt: iso(session.endedAt),
        endedBy: session.endedBy,
        pageUrl: session.pageUrl,
      })),
    }));
  },
});

/**
 * The `supportVisitors` section (#183): each widget visitor linked to the
 * person's account, in whichever organisation, with what it holds about them.
 * Never its token hash (a credential's) or its address digest, which is no
 * address the person could read.
 */
export const helpdeskVisitorsSection = defineExportSectionBuilder({
  section: "supportVisitors",
  description: "The helpdesk chat visitors linked to the person's account, and what each holds.",
  async build(subject) {
    const visitors = await findVisitorsOfUser(subject.id);
    return visitors.map((visitor) => ({
      organization: { id: visitor.organizationId },
      externalId: visitor.externalId,
      name: visitor.name,
      email: visitor.email,
      phone: visitor.phone,
      locale: visitor.locale,
      userAgent: visitor.userAgent,
      firstSeenAt: iso(visitor.firstSeenAt),
      lastSeenAt: iso(visitor.lastSeenAt),
    }));
  },
});

/**
 * The `supportAgentProfiles` section (#183): for an operator, what each
 * organisation's live chat shows them as and what they declared. A summary: the
 * working fields of the routing (when they were last given a chat) are left out.
 */
export const helpdeskAgentProfilesSection = defineExportSectionBuilder({
  section: "supportAgentProfiles",
  description: "The person's live-chat profile in each organisation they answer chats for.",
  async build(subject) {
    const profiles = await findAgentProfilesOfUser(subject.id);
    return profiles.map((profile) => ({
      organization: { id: profile.organizationId },
      displayName: profile.displayName,
      status: profile.status,
      statusChangedAt: iso(profile.statusChangedAt),
      maxConcurrentChats: profile.maxConcurrentChats,
    }));
  },
});
