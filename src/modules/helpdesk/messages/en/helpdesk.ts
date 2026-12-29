/**
 * English catalogue of the `helpdesk` module (#182). A key nothing names is
 * refused (`message-key-reachability`), so each one here is thrown somewhere.
 */
export const enHelpdesk: Readonly<Record<string, string>> = {
  // #182 C3: appending a message.
  "helpdesk.conversation_not_found": "Conversation not found.",
  "helpdesk.follow_up_not_closed": "This request is still open: write your answer on it.",
  "helpdesk.closed_read_only": "This conversation is closed; nothing more can be added to it.",
  "helpdesk.stale_reply":
    "Somebody else replied after the message you answered. Read what is new, then send again.",
  "helpdesk.message_id_taken": "This message id is already used by another message.",
  // #182 C5a: the presence limit.
  "helpdesk.rate_limited": "Too many requests for this conversation. Try again in a moment.",
  // #182 C5b: the operator's writes.
  "helpdesk.already_claimed": "Somebody else took this conversation first.",
  "helpdesk.not_assigned_to_you": "This conversation is not assigned to you.",
  "helpdesk.transfer_not_allowed":
    "You may hand over only a chat you are serving; assigning anything else needs the assign permission.",
  "helpdesk.transfer_note_required": "Say why when you move a conversation to another team.",
  "helpdesk.assignee_not_eligible":
    "This person cannot work this conversation: they need the helpdesk work permission here and a place on its team.",
  "helpdesk.department_inactive": "This team is not one of the organisation's active teams.",
  "helpdesk.cross_organization_write":
    "This conversation belongs to another organisation; only its own operators can do that.",
  "helpdesk.conflict": "This was changed after you read it. Read it again, then make your change.",
  "helpdesk.invalid_transition": "A ticket cannot move from {from} to {to}.",
  "helpdesk.ticket_not_found": "This conversation has no ticket.",
  "helpdesk.message_not_found": "Message not found.",
  "helpdesk.not_message_author": "Only the person who wrote this note can change it.",
  "helpdesk.note_not_editable":
    "Only a note can be changed, and only for ten minutes after it was written.",
  "helpdesk.message_not_redactable":
    "This message has no text to redact: it is an event, or already redacted.",
  "helpdesk.requester_not_found": "No customer known here has this id.",
  "helpdesk.bulk_params_invalid": "The {action} action needs this value.",
  // #182 C5b: the desk's sidebar entry.
  "helpdesk.nav.desk": "Helpdesk",
  "helpdesk.nav.settings": "Helpdesk settings",

  // #182 C6: the requester's tickets and guest links.
  "helpdesk.guest_link_invalid": "This link no longer opens a request. Ask the team for a new one.",
  "helpdesk.guest_tickets_off": "Requests without an account are not taken here. Please sign in.",
  "helpdesk.attachment_not_usable":
    "A file cannot be sent with this message: upload it to this request again.",

  // #182 C8: routing, the heartbeat and a team's settings.
  "helpdesk.routing_strategy_unknown":
    "“{strategy}” is not a routing strategy this helpdesk offers. Choose one of those listed.",
  "helpdesk.heartbeat_too_frequent":
    "Heartbeats are taken at most once every 10 seconds. Keep the cadence the desk was given.",

  // #182 C11: canned replies and the operator's guest link.
  "helpdesk.canned_reply_not_found": "Canned reply not found.",
  "helpdesk.canned_shortcut_taken":
    "This shortcut is already used by another reply. Choose another.",
  "helpdesk.canned_team_needs_shared": "Only a shared reply can be limited to a team.",
  "helpdesk.canned_reply_too_long":
    "With its placeholders filled, this message is longer than a message may be. Shorten it.",
  "helpdesk.not_a_guest_ticket":
    "This conversation is not a guest's ticket: its requester signs in to read it.",
  "helpdesk.guest_link_not_sent":
    "The new link could not be emailed, so the old one still works. Try again later.",
  // #183 D2: the chat widget's admin, and a visitor's identity.
  "helpdesk.widget_not_found": "Chat widget not found.",
  "helpdesk.widget_revoked": "This chat widget is revoked and can no longer be changed.",
  "helpdesk.widget_config_invalid": "Some of this widget's settings need your attention.",
  "helpdesk.widget_name_blank": "Give the widget a name.",
  "helpdesk.widget_department_invalid": "This is not one of the organisation's active teams.",
  "helpdesk.widget_origin_invalid":
    "Write one site exactly: https://, its host name and an optional port, with no path, no wildcard and no plain http.",
  "helpdesk.widget_field_duplicate": "Two fields of the form have this key.",
  "helpdesk.widget_field_options":
    "A select field needs its choices, and only a select field takes any.",
  "helpdesk.visitor_token_invalid": "This chat could not be resumed. Start a new one.",
  "helpdesk.origin_not_allowed": "This site may not use this chat widget.",
  "helpdesk.visitor_linked_elsewhere":
    "These chats belong to another account. Sign in with that account, or start a new chat.",
  "helpdesk.visitor_start_limited": "Too many new chats from this address. Try again in a minute.",
  // #183 D5: chat capacity and a team's chat settings.
  "helpdesk.over_capacity":
    "You already serve {capacity} chats, your limit. Finish one before taking another.",
  "helpdesk.office_hours_invalid":
    "These office hours cannot be read. Check the time zone, the weekdays and each interval.",
  // #182 C13: the back office's search box.
  "helpdesk.search.group": "Helpdesk",
  "helpdesk.search.ticket_title": "Ticket #{number}: {subject}",
  "helpdesk.search.conversation_title": "Conversation with {name}",
  "helpdesk.search.no_name": "No name given",
  "helpdesk.search.conversation_open": "Open",
  "helpdesk.search.conversation_closed": "Closed",
  "helpdesk.search.status.new": "New",
  "helpdesk.search.status.open": "Open",
  "helpdesk.search.status.pending": "Pending",
  "helpdesk.search.status.on_hold": "On hold",
  "helpdesk.search.status.solved": "Solved",
  "helpdesk.search.status.closed": "Closed",
  // #183 D6: a chat's end, transfer and conversion.
  "helpdesk.chat_not_live": "This conversation has no chat going on now.",
  "helpdesk.chat_transfer_refused":
    "This chat is being offered to an agent; it can be transferred once they answer.",
  "helpdesk.transfer_target_unavailable":
    "Nobody there can take this chat now: they are offline, away, at their limit or cannot work it. Choose another.",
  "helpdesk.ticket_exists": "This conversation is a ticket already.",
  // #183 D3: the chat widget's public API.
  "helpdesk.chat_already_open":
    "You already have a chat open here. Carry on in it, or end it before starting another.",
  "helpdesk.chat_ended": "This chat has ended. Start a new one to write again.",
  "helpdesk.chat_not_ended": "A chat can be rated once it has ended.",
  "helpdesk.not_a_chat":
    "This conversation is not a chat: it became a request the team answers by message.",
  "helpdesk.already_rated": "This chat has already been rated.",
  "helpdesk.offline_email_required":
    "Nobody can answer right now. Leave your email address and we will reply there.",
  "helpdesk.widget_feature_off": "This chat does not offer that.",
  "helpdesk.transcript_address_fixed":
    "Transcripts go to the email address you gave before. Leave this field empty to use it.",
  "helpdesk.transcript_email_required": "Give the email address to send the transcript to.",
  "helpdesk.chat_not_open": "There is no open chat to follow.",
  "helpdesk.widget.transcript_you": "You",
  "helpdesk.widget.transcript_support": "Support",
  "helpdesk.transcript_account_no_email":
    "Your account has no email address to send the transcript to. Add one in your account first.",
  "helpdesk.transcript_awaits_answer":
    "A transcript can be emailed once someone from the team has answered in this chat.",
  // #183 D7: typing, said live.
  "helpdesk.typing_too_frequent":
    "Typing is told at most once every 2 seconds. Keep typing; the next one will be taken.",
  // #183 D9: visitor bans.
  "helpdesk.ban_not_found": "Ban not found.",
  "helpdesk.operator_not_found": "Operator not found.",
  "helpdesk.visitor_not_found": "Visitor not found.",
  "helpdesk.ban_invalid": "Some of this ban's details need your attention.",
  "helpdesk.ban_expiry_past": "Choose an end in the future, or leave it empty to ban until lifted.",
  "helpdesk.ban_address_needs_end":
    "A ban of an address or a network must end, within 30 days: choose 1 hour, 1 day, 1 week or 30 days. Many people can share one address.",
  "helpdesk.ban_address_unknown":
    "This visitor's address was not recorded, so it cannot be banned. Ban the visitor alone.",
};
