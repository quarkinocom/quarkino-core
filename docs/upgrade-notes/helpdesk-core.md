---
kind: migration
action: none
---

Two migrations. `20270111100200_departments_composite_target` adds a unique index on
`departments (organization_id, id)`, built under a lock that blocks writes to `departments` for as
long as it takes; an organisation has a handful of teams, so that is brief.
`20270111100300_helpdesk__core` creates the helpdesk's four tables (`helpdesk_conversations`,
`helpdesk_messages`, `helpdesk_read_states`, `helpdesk_participants`) and three enums. No existing
row is read or rewritten.

The tables exist on every instance; the `helpdesk` module is opt-in and runs only where
`QUARKINO_MODULES` names it. Two system roles appear on the next reference-data sync, `Support
agent` and `Support lead`, holding the helpdesk's capabilities, which grant nothing where the module
does not run. One setting appears, `helpdesk_retention_days` (730, at least 30).
