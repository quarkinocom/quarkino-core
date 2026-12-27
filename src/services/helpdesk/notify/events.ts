import { defineNotificationEvent } from "../../notifications/events/define.js";
import type { NotificationEventDefinition } from "../../notifications/events/define.js";
import { HELPDESK_TICKETS_FEATURE } from "../features.js";

/**
 * What the helpdesk tells people about a ticket's thread (#182 C10, D-011 §7.2
 * and §7.3). The acknowledgement of a new ticket is C6's
 * `helpdesk.ticket_received` (`guest/events.ts`); these are the rest of the
 * rows that something sends today. `notify/dispatcher.ts` is the one place
 * that decides who receives which.
 *
 * ## What none of them carries
 *
 * - **A note.** Only a PUBLIC message ever reaches a requester's event, and
 *   only its text.
 * - **A message in a push.** A push says that something happened and on which
 *   ticket; the words are in the thread (D-011 §7.1 rule 6: a preview needs
 *   `helpdesk_push_preview`, which does not exist yet).
 * - **A link to the desk.** There is no setting for the panel's address, so an
 *   operator's inbox row carries the conversation's id (`inboxData`) and the
 *   panel opens it.
 *
 * ## Why the operator events are transactional
 *
 * The design's table marks them "not transactional", meaning "an operator may
 * switch them off". Here that is the group's job: `support_desk` is neither
 * mandatory nor marketing, so each operator switches them in their preferences.
 * `transactional: false` would instead ask for marketing consent and an
 * unsubscribe link, which a colleague's assignment never has, and
 * `groups.test.ts` holds a non-marketing group's events to `true`.
 */

export const REPLY_WAITING_EVENT = "helpdesk.reply_waiting";
export const REPLY_WAITING_GUEST_EVENT = "helpdesk.reply_waiting_guest";
export const ASSIGNED_EVENT = "helpdesk.assigned";
export const REQUESTER_REPLIED_EVENT = "helpdesk.requester_replied";
export const UNROUTED_WAITING_EVENT = "helpdesk.unrouted_waiting";

export const helpdeskThreadEvents: NotificationEventDefinition[] = [
  defineNotificationEvent({
    key: REPLY_WAITING_EVENT,
    label: "Helpdesk answer waiting",
    description:
      "An agent answered an account's ticket. Emailed after a short delay with up to three answers, unless the requester has already read them; their devices are told at once, without the words. A guest is told by `helpdesk.reply_waiting_guest`.",
    audience: { user: true },
    group: "enquiries",
    transactional: true,
    feature: HELPDESK_TICKETS_FEATURE,
    channels: ["EMAIL_SMTP", "push"],
    variables: ["ticketNumber", "subject", "replyBody", "conversationId"],
    defaults: {
      subject: "New answer to your request #{{ticketNumber}}",
      body: "<p>We answered your request <strong>#{{ticketNumber}}</strong>: {{subject}}.</p><blockquote>{{replyBody}}</blockquote><p>To reply, open the request in your account.</p>",
    },
    defaultsByKind: {
      // No message body in a push.
      push: {
        subject: "New answer to your request #{{ticketNumber}}",
        body: "{{subject}}",
      },
    },
  }),
  /**
   * A guest's copy of the answer email, with a fresh link to the ticket
   * (#182 C10). A departure from `ticketing-technical.md` line 474, which puts
   * `ticketUrl` on one reply event for every requester: an account has no
   * ticket path in the core, the copy carries a link only a guest has, and a
   * template has no conditionals, so the guest's email is its own event.
   */
  defineNotificationEvent({
    key: REPLY_WAITING_GUEST_EVENT,
    label: "Helpdesk answer waiting (guest)",
    description:
      "An agent answered a guest's ticket. Emailed after a short delay with up to three answers and a new link to the ticket, which ends the older ones, unless the guest has already read them.",
    audience: { user: true },
    group: "enquiries",
    transactional: true,
    // Emailed at the conversation's address, read server-side.
    guestCapable: true,
    feature: HELPDESK_TICKETS_FEATURE,
    channels: ["EMAIL_SMTP"],
    variables: ["ticketNumber", "subject", "replyBody", "ticketUrl", "linkDays", "conversationId"],
    defaults: {
      subject: "New answer to your request #{{ticketNumber}}",
      body: '<p>We answered your request <strong>#{{ticketNumber}}</strong>: {{subject}}.</p><blockquote>{{replyBody}}</blockquote><p>To read it and reply, <a href="{{ticketUrl}}">open your request</a>. This link works for {{linkDays}} days and replaces the ones we sent before; don\'t share it, because anyone who has it can read the conversation.</p>',
    },
  }),
  defineNotificationEvent({
    key: ASSIGNED_EVENT,
    label: "Helpdesk conversation assigned to you",
    description:
      "A conversation was assigned to the operator, by a colleague or by routing. Never sent for one they took themselves, nor while they have it open.",
    audience: { user: true },
    group: "support_desk",
    transactional: true,
    channels: ["inbox", "push"],
    variables: ["ticketNumber", "subject", "conversationId"],
    inboxData: ["conversationId", "ticketNumber"],
    defaults: {
      subject: "Request #{{ticketNumber}} is assigned to you",
      body: "{{subject}}",
    },
  }),
  defineNotificationEvent({
    key: REQUESTER_REPLIED_EVENT,
    label: "Helpdesk requester answered",
    description:
      "The requester wrote on a ticket: told to its assignee, or, while nobody owns it, to its team's members, at most once a minute each. Never while they have it open.",
    audience: { user: true },
    group: "support_desk",
    transactional: true,
    channels: ["push"],
    variables: ["ticketNumber", "subject", "conversationId"],
    defaults: {
      subject: "#{{ticketNumber}} is waiting for an answer",
      body: "{{subject}}",
    },
  }),
  /** #340: a ticket in nobody's queue, told to the people who can give it one. */
  defineNotificationEvent({
    key: UNROUTED_WAITING_EVENT,
    label: "Helpdesk request with no team",
    description:
      "A request that no team and nobody holds was opened, or its requester wrote on it: told to whoever may assign conversations in that organisation and sees it. One inbox row for the request, and a push at most once a minute. Never while they have it open.",
    audience: { user: true },
    group: "support_desk",
    transactional: true,
    channels: ["inbox", "push"],
    variables: ["ticketNumber", "subject", "conversationId"],
    inboxData: ["conversationId", "ticketNumber"],
    defaults: {
      subject: "Request #{{ticketNumber}} has no team",
      body: "{{subject}}",
    },
  }),
];
