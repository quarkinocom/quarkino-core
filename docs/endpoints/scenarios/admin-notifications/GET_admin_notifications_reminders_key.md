---
id: GET /admin/notifications/reminders/{key}
auth: admin
feature: "—"
permission: notifications.view
test: test/endpoint/admin/notification-reminders.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "One reminder, with the event it sends: its templates and routes are that event's, edited where every other event's are."
---

# GET /admin/notifications/reminders/{key} — scenarios

- **Auth:** admin · **Permission:** `notifications.view` (from `notifications:manage`)
- **Test:** `test/endpoint/admin/notification-reminders.test.ts`

## What it points at

A reminder sends an ordinary notification event (`eventKey`), so what the message says and which
channel carries it are set on that event, with every other event's. The reminder itself holds only
when: the switch, the offsets in minutes from its anchor, and the most it may claim per scan (S1).

A key nobody defined and a key whose module is off are the same 404 (S2, and the list's S3).

| #   | Given / When                                     | Then                                                                 | Class    |
| --- | ------------------------------------------------ | -------------------------------------------------------------------- | -------- |
| S1  | `order.unpaid`                                   | 200 with its event, switch, offsets `[60, 1440]` and batch limit 200 | happy    |
| S2  | a key nobody defined                             | 404 `NOT_FOUND`                                                      | notfound |
| S3  | a guest; an admin without `notifications:manage` | 401; 403                                                             | unauth   |

**Not applicable:** `validation` (the key is any string, and an unknown one is S2), `conflict`,
`feature-gate`, `locale`, `list`, `round-trip` (a read; the write's S1 reads through it),
`ownership` (the instance's), `pii`.
