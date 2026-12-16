---
id: GET /admin/notifications/reminders/{key}/occurrences
auth: admin
feature: "—"
permission: notifications.view
test: test/endpoint/admin/notification-reminders.test.ts
dependsOn:
  - PATCH /admin/notifications/reminders/{key}
settings: []
i18n: n/a
notes: "🔒 Platform administrators only: an occurrence names an order, a basket or an account of any organisation, and carries no organisation of its own to narrow by."
---

# GET /admin/notifications/reminders/{key}/occurrences — scenarios

- **Auth:** admin · **Permission:** `notifications.view`, **and** a platform administrator
- **Test:** `test/endpoint/admin/notification-reminders.test.ts`

## What became of each

An occurrence is the claim that one reminder was due for one subject at one offset. Since #1330 its
status says what happened to its message: `SENT` when a delivery was accepted, `SKIPPED` with the
reason when nothing reached anybody (the order was paid, the recipient switched the group off, there
was nobody to write to), `CANCELLED` when the subject resolved before it fired, `PENDING` until
then. "Why did this customer not get the reminder" is answered here, and was answerable nowhere.

The row holds the subject's type and id and nothing about the person: no address, no name, not what
the message said.

## The platform's to read

The table is instance-wide by design: the subject carries the organisation, and a copy on the
occurrence would be that scope written twice. So the list cannot be narrowed to one organisation's
subjects without reading each subject, and it is not offered to an operator of one organisation at
all (S6, a 403). The definitions and the switch are the instance's, as the event registry is.

## Paged

Newest first, sortable by `createdAt` and `dueAt`, narrowed by `status` and by a `createdAt` range.
Measured over 300 occurrences of one reminder: p95 24 ms.

| #   | Given / When                                                  | Then                                                                         | Class      |
| --- | ------------------------------------------------------------- | ---------------------------------------------------------------------------- | ---------- |
| S1  | a reminder with a skipped and a pending occurrence            | 200; both, each with its subject, offset, status and reason; `total`, `page` | list       |
| S2  | `status=SKIPPED`; a page past the end                         | the one skipped; an empty page with the same total                           | list       |
| S3  | another reminder's path                                       | an empty list                                                                | ownership  |
| S4  | a status nobody writes, an unknown sort, an unknown parameter | 400 each                                                                     | validation |
| S5  | a key nobody defined                                          | 404 `NOT_FOUND`                                                              | notfound   |
| S6  | 🔒 an operator of one organisation, holding the capability    | 403                                                                          | forbidden  |
| S7  | a guest; an admin without `notifications:manage`              | 401; 403                                                                     | unauth     |

**Not applicable:** `conflict`, `feature-gate`, `locale` (a reason is the scheduler's own sentence,
recorded as it was written), `round-trip` (a read), `pii` (ids and statuses only).
