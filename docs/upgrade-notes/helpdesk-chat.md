---
kind: migration
action: none
---

One migration, `20270112100700_helpdesk__chat`. It creates the helpdesk's four chat tables
(`helpdesk_chat_sessions`, `helpdesk_widgets`, `helpdesk_visitors`, `helpdesk_agent_profiles`) and
two enums. On `helpdesk_conversations` it adds a unique index on `(organization_id, id)` and a key
from `requester_visitor_id` to the visitors, both under a lock that blocks writes to the table; the
helpdesk serves nothing before this release, so the table is empty and that is instant. A trigger
on the conversations keeps each visitor's `no_conversation_since`, which its retention ages from.
No existing row is read or rewritten.

The tables exist on every instance; the `helpdesk` module is opt-in. A new retention job,
`helpdesk_visitors`, deletes a widget visitor no conversation has named for 30 days; until the chat
serves there are none.
