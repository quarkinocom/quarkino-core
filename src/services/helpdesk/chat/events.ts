import { defineNotificationEvent } from "../../notifications/events/define.js";
import type { NotificationEventDefinition } from "../../notifications/events/define.js";
import { HELPDESK_CHAT_FEATURE } from "../features.js";

/** The event that emails a widget visitor the public thread of their chat. */
export const CHAT_TRANSCRIPT_EVENT = "helpdesk.chat_transcript";

/**
 * What the chat widget emails (#183 D3, livechat-technical §3.1): the
 * transcript a visitor asked for, to their own address only (the one the
 * visitor gave, kept on the visitor). The public thread only: never a note,
 * never an event, never an operator's address.
 */
export const helpdeskChatEvents: NotificationEventDefinition[] = [
  defineNotificationEvent({
    key: CHAT_TRANSCRIPT_EVENT,
    label: "Helpdesk chat transcript",
    description:
      "A widget visitor asked for their chat by email: the public messages of the conversation, sent to the address the visitor gave.",
    audience: { user: true },
    group: "enquiries",
    transactional: true,
    // A visitor has an address and no account; it is read from the visitor, server-side.
    guestCapable: true,
    feature: HELPDESK_CHAT_FEATURE,
    channels: ["EMAIL_SMTP"],
    variables: ["organizationName", "transcript", "conversationId"],
    defaults: {
      subject: "Your chat with {{organizationName}}",
      body: "<p>Here is your chat with {{organizationName}}, as you asked.</p><pre>{{transcript}}</pre>",
    },
  }),
];
