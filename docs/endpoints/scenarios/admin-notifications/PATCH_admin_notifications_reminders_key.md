---
id: PATCH /admin/notifications/reminders/{key}
auth: admin
feature: "—"
permission: notifications.edit
test: test/endpoint/admin/notification-reminders.test.ts
dependsOn:
  - GET /admin/notifications/reminders/{key}
settings: []
i18n: n/a
notes: "🔴 The switch that decides whether customers are written to on a timer. Each write ends at the scan: a setting stored and not obeyed is the defect this route exists to end."
---

# PATCH /admin/notifications/reminders/{key} — scenarios

- **Auth:** admin · **Permission:** `notifications.edit` (from `notifications:manage`)
- **Test:** `test/endpoint/admin/notification-reminders.test.ts`

## What may be set

`isEnabled`, `offsetsMinutes` and `batchLimit`, any of them and at least one. Nothing else: the
label, the trigger and the event are the code's, and a body naming one is a 400 (S6).

## The next scan reads it

S1 places an order three hours ago and leaves it unpaid. With the reminder off, as shipped, a scan
claims nothing. The operator switches it on, and the next scan claims one occurrence: the order is
past the one-hour offset and not the day's. S2 moves the first offset to four hours, and the same
order is then not due. The write has no cache to bust; the scheduler reads the row on every tick.

Occurrences already claimed keep the offset they were claimed at. Changing an offset does not send
anything twice, and does not recall what was claimed.

## Offsets, each once and ascending

The scan claims one occurrence per subject and offset, so an offset given twice is one message that
reads as two: refused (S3), where sorting is done for the operator (S2). At most six, each between a
minute and a year.

A reminder that is **on** has a time to fire at. Switching one on with no offsets is refused, in one
request or across two (S4): emptying the offsets of a reminder that is off is allowed, and it then
cannot be switched on until it has one.

## One that keeps its own timing

The hold reminder's lead time is the shop's `hold_expiry_notice_hours` setting, read by its own
sweep. It is switched here like the others, and takes no offsets at all, since nothing would read
them (S5).

## Audited with both sides

`notification_reminder.update`, with the three settings before and after (S1). Switching a marketing
reminder on is a decision somebody will be asked about.

| #   | Given / When                                                                                                                  | Then                                                                          | Class      |
| --- | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ---------- |
| S1  | `isEnabled: true` on a reminder with an overdue subject                                                                       | 200; read back on; audited with `before` and `after`; the next scan claims it | round-trip |
| S2  | offsets out of order, with a batch limit                                                                                      | 200; stored ascending; the scan reads the new first offset                    | happy      |
| S3  | an offset given twice                                                                                                         | 422 on `offsetsMinutes`; nothing stored                                       | validation |
| S4  | on with no offsets; emptied while off, then switched on                                                                       | 422 on `offsetsMinutes` both times; emptying while off is a 200               | validation |
| S5  | the hold reminder: switched on; given an offset                                                                               | 200 with no offsets; 422 on `offsetsMinutes`                                  | validation |
| S6  | an empty body, zero, a fraction, seven offsets, over a year, a batch out of range, a non-boolean, a null, an undeclared field | 400 each                                                                      | validation |
| S7  | a key nobody defined                                                                                                          | 404 `NOT_FOUND`                                                               | notfound   |
| S8  | a guest; an admin without `notifications:manage`                                                                              | 401; 403; the reminder is still off                                           | unauth     |

**Not applicable:** `conflict` (the last write wins: two operators setting one reminder lose
nothing a third read would not show), `feature-gate` (a reminder of a disabled module is S7's 404,
held by the list's S3), `locale`, `list`, `ownership` (the instance's), `pii`.
