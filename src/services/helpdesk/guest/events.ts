import { defineNotificationEvent } from "../../notifications/events/define.js";
import type { NotificationEventDefinition } from "../../notifications/events/define.js";
import { HELPDESK_TICKETS_FEATURE } from "../features.js";

/** The event that carries a guest's link to their ticket. */
export const TICKET_RECEIVED_EVENT = "helpdesk.ticket_received";

/**
 * The acknowledgement of a new ticket (#182 C6, D-011 §7.2), one event for
 * both kinds of requester:
 *
 * - a guest is emailed their link, which is their one way back to the ticket
 *   (`issueGuestLink`, email only);
 * - an account gets an inbox row (#182 C10, `notify/dispatcher.ts`, inbox
 *   only). It is not emailed: the email's copy is the guest's link and how
 *   long it lasts, which an account has no use for, and the account finds the
 *   ticket in its own list.
 *
 * The reply and the operator's notices are in `notify/events.ts`.
 */
export const helpdeskRequesterEvents: NotificationEventDefinition[] = [
  defineNotificationEvent({
    key: TICKET_RECEIVED_EVENT,
    label: "Helpdesk ticket received",
    description:
      "Acknowledges a new ticket: a guest is emailed its number and the link that opens it; an account gets an inbox row.",
    audience: { user: true },
    group: "enquiries",
    transactional: true,
    // A guest has an address and no account: the link is their one way back
    // to the ticket. The address always comes from the conversation, server-side.
    guestCapable: true,
    feature: HELPDESK_TICKETS_FEATURE,
    channels: ["EMAIL_SMTP", "inbox"],
    variables: ["ticketNumber", "subject", "ticketUrl", "linkDays", "conversationId"],
    // The inbox row links to the conversation by id; the subject is in its copy.
    inboxData: ["conversationId", "ticketNumber"],
    defaults: {
      subject: "{{siteName}} received your request #{{ticketNumber}}",
      // Nothing the requester typed (#183 D3 review): an acknowledgement goes
      // to an address nobody proved, so it carries the number and the link only.
      body: '<p>We received your request <strong>#{{ticketNumber}}</strong>.</p><p><a href="{{ticketUrl}}">Open your request</a> to read our answers and reply. The link works for {{linkDays}} days; keep it to yourself, as anyone who has it can read the conversation.</p>',
    },
    defaultsByKind: {
      inbox: {
        subject: "We received your request #{{ticketNumber}}",
        body: "{{subject}}",
      },
    },
  }),
];
