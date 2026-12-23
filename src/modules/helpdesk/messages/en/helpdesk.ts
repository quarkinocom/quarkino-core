/**
 * English catalogue of the `helpdesk` module (#182). A key nothing names is
 * refused (`message-key-reachability`), so each one here is thrown somewhere.
 */
export const enHelpdesk: Readonly<Record<string, string>> = {
  // #182 C3: appending a message.
  "helpdesk.conversation_not_found": "Conversation not found.",
  "helpdesk.closed_read_only": "This conversation is closed; nothing more can be added to it.",
  "helpdesk.stale_reply":
    "Somebody else replied after the message you answered. Read what is new, then send again.",
  "helpdesk.message_id_taken": "This message id is already used by another message.",
  // #182 C6: the requester's tickets and guest links.
  "helpdesk.guest_link_invalid": "This link no longer opens a request. Ask the team for a new one.",
  "helpdesk.guest_tickets_off": "Requests without an account are not taken here. Please sign in.",
  "helpdesk.attachment_not_usable":
    "A file cannot be sent with this message: upload it to this request again.",
};
