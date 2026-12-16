---
kind: migration
action: none
---

Five migrations, `20261011104001_wallet__top_up_products` to
`20261011104005_wallet__deposit_product_fk_valid`, create the table `wallet_top_up_products` and add
to `wallet_deposits` the columns a top-up bought as a product needs (`product_id`,
`receipt_provider_key`, `payload`, `receipt_hash`, `provider_purchase_id`, `superseded_by_id`,
`reversal_entry_id`, `refund_reported_at`), with their indexes built `CONCURRENTLY` and the foreign
key added `NOT VALID` and validated in its own step. The deposit status gains `SUPERSEDED` and
`REVERSED`. Every new column is nullable and no existing row is rewritten. Nothing is asked of an
instance that upgrades.

What changes for a client is nothing: the new setting `wallet_deposit_mode` defaults to
`free_amount`, under which `POST /me/wallets/{id}/deposits` takes `{ amountMinor }` and answers what
it did. The route is now served by the wallet module and asks whoever takes payments to start one
(`wallet.topUp.payment`, answered by commerce), so an instance with the wallet and **without**
commerce answers a free amount with 422 `wallet.deposit_amount_unavailable` where it answered 404.

A top-up product is sold only once a module declares a receipt provider
(`wallet.topUp.receiptProvider`) and an operator creates a product on it and switches it on
(`docs/wallet.md`). The operator routes need the new `wallet_top_up_products` permissions, which a
role holding `settings:manage` already has.
