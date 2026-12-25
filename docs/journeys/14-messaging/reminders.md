# Reminders

Messages the clock sends: "your hold ends soon", "your order waits to be paid", "you left a basket", "we have not seen you for half a year". The code declares them, all off. An operator decides which run, when, and how many at a time.

## Who, and what must be true first

- **Changing a reminder is only for an operator who speaks for the instance (#222):** acting in its own organisation, or holding the permission for every one. Anyone else is 403 `organization.instance_only`; reading stays open.
- **Operator** "System > Notifications", tab "Reminders": `notifications.list`, `.view`, `.edit`. The occurrences also ask that they speak for the platform: 403 otherwise.
- The module with the scanner. Four belong to commerce; the fifth, `membership.expiring` (F-235), to the module that composes the membership scanner (_unverified_ which). An instance without them has an empty list.
- The reminder's event on, with a route and a text. A marketing one also needs `{{unsubscribeUrl}}` in its text and a lawful basis per recipient.

| Reminder               | Anchor                                                    | Ships with             | Kind                                                             |
| ---------------------- | --------------------------------------------------------- | ---------------------- | ---------------------------------------------------------------- |
| `reservation.expiring` | The hold's end, by the shop's `hold_expiry_notice_hours`  | No offsets             | Service. Sends by itself; claims no occurrences                  |
| `order.unpaid`         | After the order was placed                                | 1 h, 24 h              | Service                                                          |
| `cart.abandoned`       | After the basket last changed                             | 4 h                    | Marketing: consent, or a previous customer under the soft opt-in |
| `customer.dormant`     | After the last paid order                                 | 180 days               | Marketing, only with consent on the account                      |
| `membership.expiring`  | Before the end of a membership that does not renew itself | 7 days, off by default | Service                                                          |

## The map

```mermaid
stateDiagram-v2
  [*] --> PENDING: "scan claims it, every 5 minutes"
  PENDING --> PENDING: "quiet hours or cap, put off"
  PENDING --> SENT: "a delivery was accepted"
  PENDING --> CANCELLED: "paid, emptied, switched off"
  PENDING --> SKIPPED: "nobody to write to, no consent, no route"
```

## Journeys

### J1. An operator starts reminding about unpaid orders

1. `GET /admin/notifications/reminders/` → each with label, description, event, `isEnabled: false`, offsets in minutes, `usesOffsets`, `batchLimit`.
2. They open the text of `order.unpaid_reminder` in [templates](templates.md) and test it first.
3. `GET /admin/notifications/reminders/{key}` → the form: hours in the screen, minutes in the call.
4. `PATCH /admin/notifications/reminders/{key}` `{isEnabled: true, offsetsMinutes: [60, 1440], batchLimit: 50}` → 200.
5. Within five minutes the first are claimed, for **orders that already exist**.

**Result.** One message per order and offset, ever.

**If, and else.**

| What is different                                              | Answer                                                                          | What the person sees                      | What next                                                                                         |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Unknown key, or its module off                                 | 404 `notification.reminder_not_found`                                           | —                                         | —                                                                                                 |
| On, with no offsets                                            | 422 `notification.reminder_needs_an_offset` under `offsetsMinutes`              | —                                         | Add one                                                                                           |
| An offset twice                                                | 422 `notification.reminder_offsets_repeat`                                      | —                                         | —                                                                                                 |
| Offsets on the hold reminder                                   | 422 `notification.reminder_offsets_not_used`                                    | Hide the field where `usesOffsets: false` | The shop's setting                                                                                |
| More than 6, under 1, over a year; batch outside 1–1000; empty | 400                                                                             | —                                         | —                                                                                                 |
| The first evening after switching on                           | Every old unpaid order, the oldest first, `batchLimit` per offset and scan      | Customers of last year are written to     | There is no "only from now on". Start with a small batch and look at J2 (see Seen as a product 1) |
| An old order is past **both** offsets                          | Both messages in one evening                                                    | Two in a row                              | Same                                                                                              |
| A third offset after the workflow's auto-cancel                | 200: the two are not compared; at the send a cancelled order is skipped (F-244) | No reminder for a cancelled order         | Keep the last one before it                                                                       |
| Two operators                                                  | Last write wins                                                                 | Audit holds before and after              | —                                                                                                 |
| Second click                                                   | The same                                                                        | —                                         | —                                                                                                 |

**What else changes.** Audit `NotificationReminderUpdate` with before and after. **Order and time.** Read by the next scan; claimed ones keep their offset. **Can it be taken back.** Switch it off: what is claimed and not sent becomes `CANCELLED` "the reminder was switched off". Sent ones are sent.

### J2. "Why did she not get it?"

1. `GET /admin/notifications/reminders/{key}/occurrences?status=SKIPPED` (bounded by `createdAt`, sorted by created or due) → subject type and id, offset, due, status, reason.
2. By the reason: "the order is PAID"; "there is nobody to write to" (a guest's basket has no address); the skip reasons of the delivery, joined; "no route delivered it: the event is switched off, or has no channel".
3. With the subject's id, on to the order or the person.

**Result.** The answer, for as long as the instance lives: occurrences are never purged, for they are the promise of "once".

**If, and else.** Operator of another organisation: 403. The list cannot be searched by subject, so "this order" means paging. The hold reminder has no occurrences: its messages are in the [log](delivery-log-and-tracking.md) only. Never switched on: empty. A `PENDING` one long overdue: see J3.

**What else changes.** Nothing. **Order and time.** Re-checked at the send: paid in between cancels it. **Can it be taken back.** An occurrence cannot be sent again by hand.

### J3. A shop asks for quiet nights

1. In [settings](../04-instance/settings.md) somebody who may define keys sets `notifications_quiet_hours_start` (22), `_end` (8), `_timezone`, and if wanted `notifications_reminder_cap_per_window` (3) and `notifications_reminder_cap_window_hours` (24). None exists until defined.
2. A reminder due at 23:10 is put off to 08:00 of that zone; its `dueAt` moves.
3. In the morning it should go.

**Result.** It goes in the morning: the put-off job has an id of its own, with the new target time in it (F-236). A warning that would be useless by then (a membership that ends before the morning) is skipped instead of put off, "quiet hours would have delayed it past its usefulness" (F-650).

**If, and else.** Half-hour zones: the target is cut to the full UTC hour, so it may land half an hour before the end and be put off once more. Start equals end: no quiet hours. An unreadable zone: UTC. Only reminders obey quiet hours: broadcasts, order notices and everything else do not. A person has no quiet hours of their own.

**What else changes.** `dueAt`. **Order and time.** Cap and quiet hours are asked at the send. **Can it be taken back.** Delete the settings.

## Seen as a product

1. Switching on must ask "from now, or also for the 4 218 that already qualify?" and show that number. Today the operator learns it from complaints.
2. **Fixed (F-236):** `fireReminder` adds the put-off job under an id that includes the new target time (`reminderJobIdFor(occurrenceId, target)`, reminders/scheduler.ts), so the queue no longer drops it.
3. **Fixed (F-237):** each scan's own query excludes subjects already claimed (`unclaimed(...)` in the `NOT EXISTS` before the `LIMIT`, reminders/scanners.ts), so a new subject is reached however many old ones exist.
4. **Fixed (F-244):** the unpaid-order scan and `stillDue` read the order state's category and skip a cancelled or draft order (`orderUnpaidScanner`, reminders/scanners.ts).
5. **Fixed (F-245):** `overFrequencyCap` (reminders/scheduler.ts) counts the recipient's sends across all of their subjects through each scanner's `subjectsOf`.
6. **Fixed (F-235):** the reference data has a `membership.expiring` reminder naming the `membership_expiring` trigger (reminders/reference-data.ts), so it can be switched on.
7. **Fixed (F-650):** the membership scanner implements `uselessAfter` (the membership's end), and the scheduler skips rather than defers a warning past it (`src/services/notifications/reminders/scanners.ts`, `scheduler.ts`). The other scanners declare none; their subjects do not end at a known time.
8. A basket is reminded once in its life: after a second abandonment months later, the pair (basket, offset) is taken. Where an account keeps one basket, that is one message per customer for ever. The same holds for a dormant customer: once, however often they come back and leave.
9. The total in the unpaid reminder is always divided by 100 and written "EUR 12.00" (scanners.ts): wrong for a currency without cents, and not localised.
10. Open: should a person have quiet hours, and should service messages obey them?

## Operations told here

| Operation                                              | Journey | Scenario                                                                                                       |
| ------------------------------------------------------ | ------- | -------------------------------------------------------------------------------------------------------------- |
| `GET /admin/notifications/reminders/`                  | J1      | [scenario](../../endpoints/scenarios/admin-notifications/GET_admin_notifications_reminders.md)                 |
| `GET /admin/notifications/reminders/{key}`             | J1      | [scenario](../../endpoints/scenarios/admin-notifications/GET_admin_notifications_reminders_key.md)             |
| `PATCH /admin/notifications/reminders/{key}`           | J1      | [scenario](../../endpoints/scenarios/admin-notifications/PATCH_admin_notifications_reminders_key.md)           |
| `GET /admin/notifications/reminders/{key}/occurrences` | J2      | [scenario](../../endpoints/scenarios/admin-notifications/GET_admin_notifications_reminders_key_occurrences.md) |
