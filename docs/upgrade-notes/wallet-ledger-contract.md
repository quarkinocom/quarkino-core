---
kind: migration
action: none
---

Nine migrations widen the wallet's ledger so that any module can write to it through one contract.
Nothing is asked of an instance that upgrades, and none of them takes a table offline.

- `20261010191200_wallet__ledger_contract_expand` adds four nullable columns to
  `wallet_ledger_entries` (`kind_key`, `reference_type`, `reference_id`, `balance_after_minor`) and
  three to `wallet_holds` (`reference_type`, `reference_id`, `kind_key`), and makes the entries'
  `kind` column nullable. It then fills them for every existing row: the kind under its new column,
  the order, top-up or transfer an entry already names as its reference, and the balance after each
  entry as the running sum of its wallet's ledger. The fill is three passes over the entries inside the
  migration. Measured on a ledger of 300 000 entries in 2 000 wallets: 14 seconds on a developer's
  machine, during which a write to the ledger waits. An instance with a ledger much larger than
  that should upgrade in a quiet hour.
- `20261010191201_wallet__ledger_reference_index` and `20261010191202_wallet__hold_reference_index`
  each build one index on `(reference_type, reference_id)` with `CREATE INDEX CONCURRENTLY`, so
  writes continue while they build.
- `20261010194306_wallet__ledger_last_entry` adds one nullable column, `wallets.last_entry_id`, and
  sets it to each wallet's last entry. A write checks the stored balance against that one entry
  and sums the wallet's ledger only when the two disagree, so a charge costs the same on a wallet
  of a hundred thousand entries as on a new one.
- `20261010195230_wallet__hold_expiry` adds one nullable column, `wallet_holds.expires_at`, and
  `20261010195231_wallet__hold_expiry_index` indexes it with `CREATE INDEX CONCURRENTLY`. No
  existing hold is given an expiry: a hold placed before the upgrade, and every hold an order
  places, is resolved as it always was.
- `20261010202224_wallet__ledger_entry_code` adds `wallet_ledger_entries.code`, the number a
  person quotes for an entry: a sequence of the database's own, with the existing entries numbered
  in the order they were written. `20261010202225_wallet__ledger_entry_code_index` makes it unique
  with `CREATE UNIQUE INDEX CONCURRENTLY`. A gap in the numbers is a write that was rolled back and
  means nothing.
- `20261010210114_wallet__ledger_statement_index` builds one index on `(wallet_id, code)` with
  `CREATE INDEX CONCURRENTLY`: what a wallet's statement is read by.

**What changes for a reader of the tables.** An entry's kind is now `kind_key`, a text that a module
declares; the enum column `kind` is still written for the six kinds 1.0 had and is `NULL` for a kind
a module added since. A report that reads `kind` directly should read `kind_key`. The enum column
and its type are dropped in a later release, and that release's notes will say so. The API answers
the same `kind` values as before for the same entries.

**Rolling back the application, not the database.** 1.0 reads and writes these tables as they are
after the migration: every new column is nullable and it sets none of them. An entry it writes has
no `kind_key` and no `balance_after_minor`, and is read by its `kind`.

**Two jobs and one setting are new.** The worker runs `wallet-hold-sweep` every five minutes and
`wallet-reconciliation` once a day, both on the `notification-reminder` queue; nothing is
configured. `wallet_hold_max_age_minutes` (60) is how long a hold a module placed may stay
unresolved before the sweep releases it. Two operator notifications come with them,
`wallet.hold_expired` and `wallet.reconciliation_mismatch`, sent to the addresses in
`ops_notification_emails`. Every ledger entry now also writes one row to `domain_event_outbox`,
which the existing retention sweep removes fourteen days after it is dispatched.

For a module author: `walletApi` (`src/modules/wallet/public/`) is the contract, and the kinds of
entry a module writes are declared with `defineWalletEntryKind`. See `docs/wallet.md`.
