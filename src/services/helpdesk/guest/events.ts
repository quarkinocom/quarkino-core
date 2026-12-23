import { defineNotificationEvent } from "../../notifications/events/define.js";
import type { NotificationEventDefinition } from "../../notifications/events/define.js";
import { HELPDESK_TICKETS_FEATURE } from "../../../modules/helpdesk/features.js";

/** The event that carries a guest's link to their ticket. */
export const TICKET_RECEIVED_EVENT = "helpdesk.ticket_received";

/**
 * What the helpdesk tells a requester (#182 C6, D-011 §7.2). For now one
 * event, to a guest only: the acknowledgement with their link, which is their
 * one way back to the ticket. A signed-in requester finds the ticket in their
 * account; their acknowledgement, and the reply and solve notices, are the
 * notifications step's.
 */
export const helpdeskRequesterEvents: NotificationEventDefinition[] = [
  defineNotificationEvent({
    key: TICKET_RECEIVED_EVENT,
    label: "Helpdesk ticket received",
    description:
      "Acknowledges a ticket a guest opened, with its number and the link that opens it. An account finds its tickets in the account.",
    audience: { user: true },
    group: "enquiries",
    transactional: true,
    // A guest has an address and no account: the link is their one way back
    // to the ticket. The address always comes from the conversation, server-side.
    guestCapable: true,
    feature: HELPDESK_TICKETS_FEATURE,
    channels: ["EMAIL_SMTP"],
    variables: ["ticketNumber", "subject", "ticketUrl", "linkDays"],
    defaults: {
      subject: "{{siteName}} received your request #{{ticketNumber}}",
      body: '<p>We received your request <strong>#{{ticketNumber}}</strong>: {{subject}}.</p><p><a href="{{ticketUrl}}">Open your request</a> to read our answers and reply. The link works for {{linkDays}} days; keep it to yourself, as anyone who has it can read the conversation.</p>',
    },
  }),
];
