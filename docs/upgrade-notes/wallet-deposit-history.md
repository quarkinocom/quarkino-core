---
kind: migration
action: none
---

Two migrations make a wallet's deposits readable as a purchase history (M81 T81.10). Nothing is
asked of an instance that upgrades.

- `20261012152623_wallet__deposit_history_columns` adds three nullable columns to `wallet_deposits`:
  `product_key` and `product_title` (the product a deposit bought, by the key and the title it had
  when the deposit was opened) and `payment_method_key` (the payment method it is being paid
  through). Adding them rewrites no row. The deposits that bought a product are then given the key
  and the title **the product has now**, in one `UPDATE`, and the table is analysed: the name a
  product had when an older deposit was opened was not kept, so that is the closest there is.
  `payment_method_key` is not back-filled.
- `20261012152643_wallet__deposit_created_index` builds an index on the deposits' `created_at` and
  `id`, `CONCURRENTLY`, alone in its migration: it does not block a write to the deposits while it
  builds. If the build fails it leaves an invalid index; drop it and mark the migration rolled back
  before deploying again (`docs/migrations.md`).

**What is new for a client.** Four reads, all `experimental`: `GET /me/wallets/{id}/deposits` and
`GET /me/wallets/{id}/deposits/{depositId}` for a person's own purchases, and
`GET /admin/wallet/deposits` and `GET /admin/wallet/deposits/{id}` for staff. Nothing a client
already reads is removed or renamed.

**What a deposit opened before the upgrade shows.** Its product by today's key and title. Its
payment (tracking code, status, an operator's reason for refusing it) and the method's name, read
from the payments module as for any deposit. On the staff's list, the filter `method` does not
match it, because the column it reads was not filled; `status`, `userId`, `productKey` and the date
range do.

**Who may read the staff's list.** A permission of its own, `wallet_deposits.list` and
`wallet_deposits.view`. Every role that holds `users:manage` or `users:read` reaches it from the
moment the upgrade is running, system role or custom: those capabilities name it, read-only, so no
grant is written and none is needed. The new capability `wallet_deposits:view` is the same two
reads and nothing else, for a desk that finds a top-up and opens no account. No role holds it after
the upgrade; grant it in the role editor to the roles that need only that.

**An amount past what a wallet can hold is now refused with a key.** A credit, a hold, a top-up or
a transfer above 2,147,483,647 minor units, or one that would take a balance above it, was answered
with a 500 by the database's own refusal. It is now `422 wallet.amount_too_large`, asked before
anything is written, and a top-up the wallet could not be credited with is refused before its
deposit is opened (`docs/wallet.md`, "The ceiling"). `POST /admin/wallets/{id}/adjust` documents the
422 it can now answer.

**For a module author.**

- `wallet.deposit.payments` is a new point of the wallet, `experimental`: the latest payment of
  each of a page of deposits, by deposit id. The wallet answers with none and the payments module
  answers from its ledger. A module that takes a top-up's payment itself, in place of the payments
  module, wraps it to be shown in the history.
- A payable kind's `onStarted` is handed one more field, `methodKey`: the payment method the payer
  chose, or the provider's key where they chose none. A kind that ignores it is unaffected.
