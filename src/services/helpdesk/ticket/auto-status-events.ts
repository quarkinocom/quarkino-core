import { defineNotificationEvent } from "../../notifications/events/define.js";
import type { NotificationEventDefinition } from "../../notifications/events/define.js";
import { HELPDESK_TICKETS_FEATURE } from "../features.js";

/**
 * What a requester is told when the helpdesk solves their pending ticket for
 * them (#182 C11, `ticketing-technical.md` §8 and §9: "→ SOLVED + email",
 * `helpdesk.ticket_auto_solved`). The auto-close tells nobody: the design
 * names no notice for it, and a solved ticket's requester was told already.
 *
 * As C10's answer email, a guest's copy is its own event: it carries a new
 * link to the ticket, which an account has no use for, and a template has no
 * conditionals.
 */
export const TICKET_AUTO_SOLVED_EVENT = "helpdesk.ticket_auto_solved";
export const TICKET_AUTO_SOLVED_GUEST_EVENT = "helpdesk.ticket_auto_solved_guest";

export const helpdeskAutoStatusEvents: NotificationEventDefinition[] = [
  defineNotificationEvent({
    key: TICKET_AUTO_SOLVED_EVENT,
    label: "Helpdesk ticket solved for want of an answer",
    description:
      "An account's ticket waited for the requester's answer longer than the organisation's `helpdesk_pending_auto_solve_days`, and was marked solved. Emailed; an answer reopens it. A guest is told by `helpdesk.ticket_auto_solved_guest`.",
    audience: { user: true },
    group: "enquiries",
    transactional: true,
    feature: HELPDESK_TICKETS_FEATURE,
    channels: ["EMAIL_SMTP"],
    variables: ["ticketNumber", "subject", "conversationId"],
    defaults: {
      subject: "We marked your request #{{ticketNumber}} as solved",
      body: "<p>We had not heard back from you about your request <strong>#{{ticketNumber}}</strong>: {{subject}}, so we marked it as solved.</p><p>If you still need help, open the request in your account and reply: that opens it again.</p>",
    },
  }),
  defineNotificationEvent({
    key: TICKET_AUTO_SOLVED_GUEST_EVENT,
    label: "Helpdesk ticket solved for want of an answer (guest)",
    description:
      "A guest's ticket waited for their answer longer than the organisation's `helpdesk_pending_auto_solve_days`, and was marked solved. Emailed with a new link to the ticket, which ends the older ones; an answer reopens it.",
    audience: { user: true },
    group: "enquiries",
    transactional: true,
    // Emailed at the conversation's address, read server-side.
    guestCapable: true,
    feature: HELPDESK_TICKETS_FEATURE,
    channels: ["EMAIL_SMTP"],
    variables: ["ticketNumber", "subject", "ticketUrl", "linkDays", "conversationId"],
    defaults: {
      subject: "We marked your request #{{ticketNumber}} as solved",
      body: '<p>We had not heard back from you about your request <strong>#{{ticketNumber}}</strong>: {{subject}}, so we marked it as solved.</p><p>If you still need help, <a href="{{ticketUrl}}">open your request</a> and reply: that opens it again. This link works for {{linkDays}} days and replaces the ones we sent before; don\'t share it, because anyone who has it can read the conversation.</p>',
    },
  }),
];
