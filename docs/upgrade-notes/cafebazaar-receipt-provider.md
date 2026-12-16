---
kind: migration
action: none
---

One migration, `20261011193914_wallet__deposit_refund_checked_at`, adds the nullable column
`refund_checked_at` to `wallet_deposits`, with no rewrite.

Nothing is asked of an instance that upgrades, and nothing it does changes: the new receipt provider
`cafebazaar` is declared and not connected, so no product can be switched on with it until its two
settings are saved.

What is new (`docs/wallet.md`):

- A receipt provider for Cafe Bazaar, connected by `wallet_cafebazaar_package_name` and
  `wallet_cafebazaar_api_secret` (stored encrypted).
- A daily job, `wallet-top-up-refund-recheck`, asks a store that reports refunds only when asked
  about each top-up of the last thirty days, and takes back the credit of one it now reports as
  refunded. With no such store connected it asks nobody.
- An operator notification, `wallet.receipt_provider_refused`, when a store refuses the instance's
  key.
- A receipt provider may say whether it is connected (`isConfigured`). A product whose provider is
  not connected cannot be switched on, is not listed, and starts no deposit.
