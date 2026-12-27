/** English catalogue: the helpdesk's settings, capabilities, event and feature, as the panel names them (#20 D14). */
export const enHelpdeskLabels: Readonly<Record<string, string>> = {
  "helpdesk_capability.helpdesk.assign": "Assign helpdesk conversations",
  "helpdesk_capability.helpdesk.configure": "Configure the helpdesk",
  "helpdesk_capability.helpdesk.moderate": "Moderate the helpdesk",
  "helpdesk_capability.helpdesk.oversee": "Oversee every helpdesk conversation",
  "helpdesk_capability.helpdesk.reports": "Read helpdesk reports",
  "helpdesk_capability.helpdesk.work": "Work the helpdesk queues",
  "helpdesk_event.helpdesk.assigned.label": "Helpdesk conversation assigned to you",
  "helpdesk_event.helpdesk.chat_agent_replied.label": "Helpdesk chat answer waiting",
  "helpdesk_event.helpdesk.chat_assigned.label": "Helpdesk chat assigned to you",
  "helpdesk_event.helpdesk.chat_visitor_message.label": "Helpdesk chat visitor wrote",
  "helpdesk_event.helpdesk.chat_reply_waiting_guest.label": "Helpdesk chat answer waiting (guest)",
  "helpdesk_event.helpdesk.chat_waiting.label": "Helpdesk chat waiting",
  "helpdesk_event.helpdesk.guest_purge_notice.label": "Open guest conversations to be purged (ops)",
  "helpdesk_event.helpdesk.reply_waiting.label": "Helpdesk answer waiting",
  "helpdesk_event.helpdesk.reply_waiting_guest.label": "Helpdesk answer waiting (guest)",
  "helpdesk_event.helpdesk.requester_replied.label": "Helpdesk requester answered",
  "helpdesk_event.helpdesk.unrouted_waiting.label": "Helpdesk request with no team",
  "helpdesk_event.helpdesk.ticket_auto_solved.label":
    "Helpdesk ticket solved for want of an answer",
  "helpdesk_event.helpdesk.ticket_auto_solved_guest.label":
    "Helpdesk ticket solved for want of an answer (guest)",
  "helpdesk_event.helpdesk.ticket_received.label": "Helpdesk ticket received",
  "helpdesk_event.helpdesk.chat_transcript.label": "Helpdesk chat transcript",
  "helpdesk_feature.helpdesk_chat.description":
    "Visitors of the organisations' sites chat with their support agents through an embedded widget: they read the widget and who is online, start a chat, write, send files, end and rate it.",
  "helpdesk_feature.helpdesk_chat.label": "Helpdesk live chat",
  "helpdesk_feature.helpdesk_tickets.description":
    "Requesters open, read and answer their support tickets: signed in, in their account, and as a guest through the link they were emailed.",
  "helpdesk_feature.helpdesk_tickets.label": "Helpdesk tickets",
  "helpdesk_setting.group.helpdesk": "Helpdesk",
  "helpdesk_setting.helpdesk_auto_close_days.label":
    "Days a solved helpdesk ticket stays reopenable before it is closed",
  "helpdesk_setting.helpdesk_chat_idle_minutes.label":
    "Minutes a live chat may go quiet before it ends",
  "helpdesk_setting.helpdesk_chat_idle_warning_minutes.label":
    "Minutes before a quiet chat ends that the visitor is warned",
  "helpdesk_setting.helpdesk_chat_reopen_minutes.label":
    "Minutes after a chat ends that the visitor's message reopens it",
  "helpdesk_setting.helpdesk_email_delay_seconds.label":
    "Seconds an agent's answer waits before the requester is emailed",
  "helpdesk_setting.helpdesk_guest_link_days.label":
    "Days a helpdesk guest link opens its conversation",
  "helpdesk_setting.helpdesk_guest_tickets_enabled.label":
    "Visitors without an account can open a helpdesk ticket",
  "helpdesk_setting.helpdesk_intake_forms.label":
    "Forms whose submissions open a helpdesk ticket (form ids, one per line)",
  "helpdesk_setting.helpdesk_link_visitor_on_sign_in.label":
    "Link a chat visitor's conversations to the account they sign in with",
  "helpdesk_setting.helpdesk_pending_auto_solve_days.label":
    "Days a pending helpdesk ticket waits for an answer before it is solved (0: never)",
  "helpdesk_setting.helpdesk_push_preview.label":
    "Show the first words of a visitor's chat message in an operator's push notification",
  "helpdesk_setting.helpdesk_retention_days.label":
    "Days a closed helpdesk conversation is kept (30 or more)",
  "helpdesk_setting.helpdesk_unrouted_visible_to.label":
    "Who sees helpdesk conversations routed to no department",
  "helpdesk_setting.helpdesk_unrouted_visible_to.option.agents": "Every agent",
  "helpdesk_setting.helpdesk_unrouted_visible_to.option.leads": "Department leads only",
  "helpdesk_widget.category.desk": "Helpdesk",
  "helpdesk_widget.mine.description": "Open helpdesk conversations assigned to you.",
  "helpdesk_widget.mine.title": "Assigned to me",
  "helpdesk_widget.open.description": "Open helpdesk conversations you may see.",
  "helpdesk_widget.open.title": "Open conversations",
  "helpdesk_widget.unassigned.description":
    "Open helpdesk conversations you may see that nobody owns.",
  "helpdesk_widget.unassigned.title": "Unassigned conversations",
};
