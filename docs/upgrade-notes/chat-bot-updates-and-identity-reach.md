---
kind: migration
action: none
---

Two migrations (M81 T81.16). Nothing is asked of an instance that upgrades.

- `20261013055545_external_identities_unreachable_at` adds one nullable column,
  `external_identities.unreachable_at`. Adding it rewrites no row. It is set when a provider says a
  person can no longer be written to there (a bot they blocked) and cleared when they are heard
  from again. Nothing reads it to refuse anything: a send is still attempted, because for a
  messenger that announces no block and no unblock, writing is the only way to learn of either.
- `20261013061144_chat_bots__updates` creates the `chat_bots` module's one table,
  `chat_bots_updates`, and its enum type `chat_bots_update_status`. The table is created whether or
  not the instance composes the module, and is empty where it does not.

**What the table holds, where the module runs.** One row per update a messenger posted to a bot's
webhook: the messenger's own object, as it sent it. It is what makes a second delivery a no-op and
what an operator is shown of an update no handler could handle. It is personal data: rows are
deleted with the account they turned out to be from, are not part of a person's export (the person
has the conversation in their messenger), and are purged after thirty days by the retention job
`chat_bots_updates`, whose window an operator may shorten to no less than two days.

**Rolling back.** The release before this one reads neither the column nor the table, and runs
with both present.
