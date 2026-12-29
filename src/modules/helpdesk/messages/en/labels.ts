/** English catalogue: the helpdesk's settings, capabilities, event and feature, as the panel names them (#20 D14). */
export const enHelpdeskLabels: Readonly<Record<string, string>> = {
  "helpdesk_capability.helpdesk.assign": "Assign helpdesk conversations",
  "helpdesk_capability.helpdesk.configure": "Configure the helpdesk",
  "helpdesk_capability.helpdesk.moderate": "Moderate the helpdesk",
  "helpdesk_capability.helpdesk.oversee": "Oversee every helpdesk conversation",
  "helpdesk_capability.helpdesk.reports": "Read helpdesk reports",
  "helpdesk_capability.helpdesk.work": "Work the helpdesk queues",
  "helpdesk_event.helpdesk.assigned.label": "Helpdesk conversation assigned to you",
  "helpdesk_event.helpdesk.assigned.description":
    "When a conversation is assigned to an operator by a colleague or by routing, unless they took it themselves or have it open. Sent to that operator.",
  "helpdesk_event.helpdesk.chat_agent_replied.label": "Helpdesk chat answer waiting",
  "helpdesk_event.helpdesk.chat_agent_replied.description":
    "When an operator answers a chat its customer has not open. Told to the customer's devices after ten seconds, and by email a little later if still unread.",
  "helpdesk_event.helpdesk.chat_assigned.label": "Helpdesk chat assigned to you",
  "helpdesk_event.helpdesk.chat_assigned.description":
    "When a live chat is assigned to an operator by a colleague or by routing, unless they took it themselves or have it open. Sent to that operator.",
  "helpdesk_event.helpdesk.chat_visitor_message.label": "Helpdesk chat visitor wrote",
  "helpdesk_event.helpdesk.chat_visitor_message.description":
    "When a visitor writes in a chat while its operator is not looking at it. At most once in 30 seconds. Sent to that operator.",
  "helpdesk_event.helpdesk.chat_reply_waiting_guest.label": "Helpdesk chat answer waiting (guest)",
  "helpdesk_event.helpdesk.chat_reply_waiting_guest.description":
    "When an operator answers a guest's chat while the guest is away. Sent by email a little later to the address they left, once until they come back, with a link to the conversation.",
  "helpdesk_event.helpdesk.chat_waiting.label": "Helpdesk chat waiting",
  "helpdesk_event.helpdesk.chat_waiting.description":
    "When a chat waits and nobody has picked it up. At most once in 30 seconds. Sent to its team's operators who are online or, when it has no team, to the online operators who may take it.",
  "helpdesk_event.helpdesk.guest_purge_notice.label": "Open guest conversations to be purged (ops)",
  "helpdesk_event.helpdesk.guest_purge_notice.description":
    "About 30 days before open conversations of guests that have long been silent are deleted. Sent to the operations addresses of the organisation.",
  "helpdesk_event.helpdesk.reply_waiting.label": "Helpdesk answer waiting",
  "helpdesk_event.helpdesk.reply_waiting.description":
    "When an operator answers a customer's ticket and the answer is not read. Told to the customer's devices at once, and by email a little later.",
  "helpdesk_event.helpdesk.reply_waiting_guest.label": "Helpdesk answer waiting (guest)",
  "helpdesk_event.helpdesk.reply_waiting_guest.description":
    "When an operator answers a guest's ticket and the answer is not read. Sent to the guest by email a little later, with a new link to the ticket.",
  "helpdesk_event.helpdesk.requester_replied.label": "Helpdesk requester answered",
  "helpdesk_event.helpdesk.requester_replied.description":
    "When a customer writes on a ticket. At most once a minute. Sent to the operator it is assigned to, or to its team while nobody has it.",
  "helpdesk_event.helpdesk.unrouted_waiting.label": "Helpdesk request with no team",
  "helpdesk_event.helpdesk.unrouted_waiting.description":
    "When a request that has no team and no operator is opened, or its customer writes on it. A push at most once a minute. Sent to the operators who may assign conversations.",
  "helpdesk_event.helpdesk.ticket_auto_solved.label":
    "Helpdesk ticket solved for want of an answer",
  "helpdesk_event.helpdesk.ticket_auto_solved.description":
    "When a customer's ticket is marked as solved because its question was not answered in the days the settings allow. Sent to the customer; an answer opens it again.",
  "helpdesk_event.helpdesk.ticket_auto_solved_guest.label":
    "Helpdesk ticket solved for want of an answer (guest)",
  "helpdesk_event.helpdesk.ticket_auto_solved_guest.description":
    "When a guest's ticket is marked as solved because its question was not answered in the days the settings allow. Sent to the guest, with a new link to the ticket.",
  "helpdesk_event.helpdesk.ticket_received.label": "Helpdesk ticket received",
  "helpdesk_event.helpdesk.ticket_received.description":
    "When a new ticket is opened. Sent to the person who opened it: a guest gets its number and link by email, a customer a line in their inbox.",
  "helpdesk_event.helpdesk.chat_transcript.label": "Helpdesk chat transcript",
  "helpdesk_event.helpdesk.chat_transcript.description":
    "When a visitor asks for a copy of their chat by email. Sent to the address they gave.",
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
