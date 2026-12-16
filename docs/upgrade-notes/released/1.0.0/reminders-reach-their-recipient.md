---
kind: module
action: required
---

Scheduled reminders now reach the person they are about. Until this release a fired reminder was
recorded as sent and written to nobody: the unpaid-order, abandoned-basket, dormant-customer and
membership-expiry reminders have never delivered a message, on any instance. (The held-piece
reminder sends by itself and was not affected.)

**Before upgrading, look at which reminders are switched on**: the rows of `notification_reminders`
with `is_enabled` true. One that has been on, and silent, starts sending with this release. All four
ship switched off, and before this release nothing but the database could switch one on, so an
instance nobody has edited there has none on. After upgrading, `GET /admin/notifications/reminders/`
lists them, `PATCH /admin/notifications/reminders/{key}` switches and times one, and
`GET /admin/notifications/reminders/{key}/occurrences` says what became of each occurrence.

What a reminder's occurrence says is now what happened: `SENT` when a delivery was accepted,
`SKIPPED` with the reason when the message reached nobody.

The abandoned-basket reminder is marketing. It reaches an account that has consented, and, new in
this release, an account that has bought before and has not objected (the soft opt-in). Such a
message carries a one-click link, `GET /notifications/opt-out/{token}`, that switches marketing off
for the account; the storefront needs a page at `/notifications/opted-out` for the redirect to land
on, which reads `?status=opted_out|invalid`.

For a module of your own:

- A reminder scanner must implement `recipient(subjectId)`: who the occurrence is written to, read
  when it is sent, or `null`. `DueOccurrence.recipient` is gone; nothing read it.
- A consent record contributed to `kernel.notifications.consent` must implement
  `objected(address)`: whether the address has said no. Return `false` where the record cannot tell.
- `notify()` resolves to what it did (`accepted`, `duplicates`, `skipped`, `notEnqueued`), and takes
  `existingCustomers`. Both are additions. `notEnqueued` counts deliveries the queue refused: each
  is closed as `FAILED` with `not_enqueued`, and asking again with the same `dedupeKey` sends it.
