---
kind: migration
action: none
---

One migration, `20261014182610_webhooks`, creates two empty tables, `webhook_subscriptions` and
`webhook_deliveries`, for outbound webhooks (#1246). No existing row is read or rewritten, and
nothing is asked of an instance that upgrades: no subscription exists until an operator makes one.
