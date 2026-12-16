---
kind: migration
action: none
---

Two migrations (M81 T81.12). Neither reads or rewrites an existing row, and nothing is asked of an
instance that upgrades.

- `20261012202346_account_merged_into` adds `users.merged_into_id`, nullable with no default: the
  account an absorbed account was merged into. Null on every existing account.
- `20261012202413_users_merged_into_index` builds the index on it, `CONCURRENTLY`, alone in its
  migration.

**What they are for.** Two accounts of one person can become one: the surviving account receives
what was the person's (orders, addresses, a balance through the wallet's ledger), and the other is
closed for good and names its survivor in the new column. `docs/identities.md` ("One account from
two") is the page.

**Nothing merges by itself.** There are two ways to a merge, and both are closed after the upgrade:

- An operator, through `POST /admin/users/{id}/absorb`, behind the new capability `users:merge` and
  a fresh step-up. **No role holds `users:merge` after the upgrade** except the super-admin, whose
  reach is everything; `users:manage` does not include it. Grant it to a role
  (`PUT /admin/roles/{id}/capabilities`) for the people who should decide that two accounts are one
  person's. A merge is not undone.
- A module that verified a person through another system, where an operator has set
  `auth_account_merge` (group `auth`) to `on_verified_identifier`. The setting is absent after the
  upgrade, which is `off`.

**The surviving account is told.** A merge by either way sends the surviving account a new
notification event, `account.absorbed_another` (group `account_security`, mandatory; email and
inbox). And a merge on a provider's word is not made into an account that has a second factor: the
module is answered `held_by_other`, as with the setting off.

**What is new for a client.** One operation, `experimental`: `POST /admin/users/{id}/absorb`.
`admin.capabilities[]` may now carry `users:merge` (`docs/api-versioning.md`). A wallet statement
may show two new kinds of entry, `ACCOUNT_MERGE_OUT` and `ACCOUNT_MERGE_IN`; `kind` there was
already an open string.

**For a module's author.** A model that points at a user now owes a decision, `merge`, in its
declaration (`docs/building-a-project.md`, step 3), and the app does not start without it, naming
the model. A module with no table that names a user owes nothing.

**Rollback.** The previous release does not read `merged_into_id`. An account absorbed before a
rollback stays what the merge left it: a closed account, which that release treats as any deleted
account.
