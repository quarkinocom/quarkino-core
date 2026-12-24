---
kind: migration
action: none
---

One migration. `20270112100600_helpdesk__tickets` creates the helpdesk's ticket and its counter
(`helpdesk_tickets`, `helpdesk_counters`) and two enums (`helpdesk_ticket_status`,
`helpdesk_priority`). Both tables are new and empty, so their keys to `helpdesk_conversations` and
`organizations` are added at once; no existing row is read or rewritten.

The tables exist on every instance; the `helpdesk` module is opt-in and runs only where
`QUARKINO_MODULES` names it. Nothing writes them yet: the routes that open and move a ticket come
in later steps of #182.
