---
kind: migration
action: none
---

A customer could pay with store credit eight times from one account: the ninth checkout, and each one after it, was
refused with 409 `wallet.hold_not_active`. Abandoned checkouts counted too. The migration adds one empty column to
`carts`. A customer who was refused can check out again after the upgrade, with nothing to repair. The release before
runs on the upgraded database, with its limit.
