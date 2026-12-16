---
kind: migration
action: none
---

Two migrations. `20261011183245_attempt_receipt_poll` adds three columns to
`notification_attempts` (`provider_message_id`, `receipt_next_check_at`, and `receipt_checks` with a
constant default), with no rewrite. `20261011183345_attempt_receipt_poll_index` builds one index on
`receipt_next_check_at` with `CONCURRENTLY`, alone in its file, so writes to the table are not
blocked while it is built.

Nothing is asked of an instance that upgrades. No existing attempt changes: none has a time to be
asked at, so none is asked about.

What is new (`docs/sms-gateways.md`): a gateway that reports delivery only when asked is asked. An
IPPanel message sent after the upgrade is `pending` until the gateway says `delivered` or
`undelivered`, and `unknown` after a day without an answer. A report over attempts may now read the
receipt state `unknown`. Where the gateway reports the real cost of a message, the usage ledger
holds that in place of the configured price.
