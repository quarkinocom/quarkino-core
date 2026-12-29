import { defineNotificationEvent } from "../../notifications/events/define.js";
import type { NotificationEventDefinition } from "../../notifications/events/define.js";
import { HELPDESK_CHAT_FEATURE } from "../features.js";

/**
 * What the helpdesk tells people about a live chat (#183 D8, D-011 §7.2 and
 * §7.3, `livechat-technical.md` §9, `livechat-product.md` §9).
 * `notify/chat.ts` decides who receives which, and when.
 *
 * ## Who is told what, on which kind
 *
 * | Event                  | To                                        | Kinds        |
 * | ---------------------- | ----------------------------------------- | ------------ |
 * | `chat_assigned`        | the operator a chat is assigned to        | inbox, push  |
 * | `chat_waiting`         | the team's effective operators, or with no team the organisation's | push |
 * | `chat_visitor_message` | the operator serving the chat             | push         |
 * | `chat_agent_replied`   | the requester, when signed in (an account)| push, email  |
 * | `chat_reply_waiting_guest` | a guest who left an address and is away | email        |
 *
 * The kinds are D-011 §7.2's (the architecture is the final word where the
 * chat design's §9 table differs): something to act on later (an assignment)
 * writes an inbox row; a chat's messages write none, because the desk's unread
 * count is their record (§7.3, "Operator inbox rows"); a waiting chat is a
 * call to pick it up now, so a push alone. The requester's push goes at once
 * after a short wait, its email after `helpdesk_email_delay_seconds`, and only
 * for what they have not received meanwhile (C10's `requester-email.ts`).
 *
 * ## What a push carries
 *
 * Nothing the visitor typed, unless the instance and the organisation both
 * switched `helpdesk_push_preview` on (D-011 §7.1 rule 6); then the first
 * {@link PUSH_PREVIEW_CHARS} characters of the newest message, and nothing
 * else. Not the visitor's name either: it is typed by the visitor too, and a
 * phone's lock screen shows it to whoever is near. The inbox row of an
 * assignment, read inside the panel, names the visitor.
 *
 * Every event declares `helpdesk_chat`: with the feature off, `notify()` drops
 * each one. The operator events are `support_desk` and transactional, for the
 * reason `events.ts` gives; each operator switches them in their preferences.
 */

export const CHAT_ASSIGNED_EVENT = "helpdesk.chat_assigned";
export const CHAT_WAITING_EVENT = "helpdesk.chat_waiting";
export const CHAT_VISITOR_MESSAGE_EVENT = "helpdesk.chat_visitor_message";
export const CHAT_AGENT_REPLIED_EVENT = "helpdesk.chat_agent_replied";
export const CHAT_REPLY_WAITING_GUEST_EVENT = "helpdesk.chat_reply_waiting_guest";

/**
 * The most characters of a visitor's message a push may carry, when the
 * preview is on. A phone's banner shows about two lines; more is only more of
 * a stranger's words on a lock screen.
 */
export const PUSH_PREVIEW_CHARS = 80;

export const helpdeskChatEvents: NotificationEventDefinition[] = [
  defineNotificationEvent({
    key: CHAT_ASSIGNED_EVENT,
    label: "Helpdesk chat assigned to you",
    description:
      "A live chat was assigned to the operator, by a colleague or by routing. Never sent for one they took themselves, nor while they have it open.",
    audience: { user: true },
    group: "support_desk",
    transactional: true,
    feature: HELPDESK_CHAT_FEATURE,
    channels: ["inbox", "push"],
    variables: ["visitorName", "conversationId"],
    inboxData: ["conversationId"],
    defaults: {
      subject: "A chat with {{visitorName}} is assigned to you",
      body: "Open it in the desk to answer.",
    },
    defaultsByKind: {
      // No visitor's words in a push, their name included.
      push: {
        subject: "A chat is assigned to you",
        body: "Open it in the desk to answer.",
      },
    },
  }),
  defineNotificationEvent({
    key: CHAT_WAITING_EVENT,
    label: "Helpdesk chat waiting",
    description:
      "A visitor's chat has waited without being picked up. Sent to its team's online operators only, or, when it has no team, to the online operators who may work such chats; at most once in 30 seconds each, and never to one who has it open.",
    audience: { user: true },
    group: "support_desk",
    transactional: true,
    feature: HELPDESK_CHAT_FEATURE,
    channels: ["push"],
    variables: ["conversationId"],
    defaults: {
      subject: "A chat is waiting",
      body: "A visitor is waiting for an answer.",
    },
  }),
  defineNotificationEvent({
    key: CHAT_VISITOR_MESSAGE_EVENT,
    label: "Helpdesk chat visitor wrote",
    description:
      "The visitor wrote in a chat the operator serves while they were not looking at it. Their messages are collected for ten seconds and told in one notification, at most once in 30 seconds; it carries a message's first words only if the preview setting is on.",
    audience: { user: true },
    group: "support_desk",
    transactional: true,
    feature: HELPDESK_CHAT_FEATURE,
    channels: ["push"],
    variables: ["count", "preview", "conversationId"],
    defaults: {
      subject: "Unread chat messages: {{count}}",
      body: "{{preview}}",
    },
  }),
  defineNotificationEvent({
    key: CHAT_AGENT_REPLIED_EVENT,
    label: "Helpdesk chat answer waiting",
    description:
      "An agent answered a signed-in requester's chat while their chat was not open. Their devices are told after ten seconds, without the words; the email follows after a short delay with up to three answers, unless they have received them meanwhile.",
    audience: { user: true },
    group: "enquiries",
    transactional: true,
    feature: HELPDESK_CHAT_FEATURE,
    channels: ["EMAIL_SMTP", "push"],
    variables: ["count", "replyBody", "conversationId"],
    defaults: {
      subject: "New answer in your support chat",
      body: "<p>We answered you in your support chat:</p><blockquote>{{replyBody}}</blockquote><p>To reply, open the chat again.</p>",
    },
    defaultsByKind: {
      // No message body in a push.
      push: {
        subject: "New answer in your support chat",
        body: "Unread answers: {{count}}",
      },
    },
  }),
  /**
   * A guest's own event, as a ticket's is (`reply_waiting_guest`): it carries a
   * link only a guest has. Nothing anybody typed is in it, the answer included:
   * the address was typed into a chat form and nobody proved it (#340).
   */
  defineNotificationEvent({
    key: CHAT_REPLY_WAITING_GUEST_EVENT,
    label: "Helpdesk chat answer waiting (guest)",
    description:
      "An agent answered a guest's chat while the guest was away. Emailed after a short delay to the address they left, once until they come back, with a link that opens the conversation and without the words.",
    audience: { user: true },
    group: "enquiries",
    transactional: true,
    // Emailed at the conversation's address, read server-side.
    guestCapable: true,
    feature: HELPDESK_CHAT_FEATURE,
    channels: ["EMAIL_SMTP"],
    variables: ["chatUrl", "linkDays", "conversationId"],
    defaults: {
      subject: "New answer in your support chat",
      body: '<p>We answered you in your support chat.</p><p>To read it and reply, <a href="{{chatUrl}}">open your chat</a>. This link works for {{linkDays}} days and replaces the ones we sent before; don\'t share it, because anyone who has it can read the conversation.</p>',
    },
  }),
];
