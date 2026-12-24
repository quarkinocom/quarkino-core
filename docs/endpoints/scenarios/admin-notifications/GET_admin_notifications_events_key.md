---
id: GET /admin/notifications/events/{key}
auth: admin
feature: n/a
test: test/endpoint/admin/notification-events.test.ts
dependsOn:
  - GET /admin/notifications/events/
settings: []
i18n: n/a
notes: "The declared variable list includes the AMBIENT `siteName`, which is what makes the shipped default template re-savable. Asserted here and exercised end to end on the PUT."
---

# GET /admin/notifications/events/{key} — one event

- **Auth:** admin (`notifications.view` ← `notifications:manage`) · **Feature:** none
- **Test:** `test/endpoint/admin/notification-events.test.ts`

## The ambient variable

`account.welcome` declares `variables: ["firstName"]` in code, and the template it ships with reads
_"Welcome to {{siteName}}"_. Those two facts are only compatible because
`AMBIENT_TEMPLATE_VARIABLES` is appended to what this endpoint reports.

It is worth an assertion because the failure would not look like a missing feature. It would look
like this: an operator opens the template editor, changes one word, presses Save, and is told the
template references an undeclared variable — about a template they did not write and cannot fix.

Measured: removing the append reddens this scenario and five others across the two template
documents. The full list is on the PUT document, including the one that reddened as a bystander.

## Scenarios

| #   | Class     | Expect                                                                                                                                                                                                                |
| --- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | happy     | 200 — routes and declared variables, including the ambient one                                                                                                                                                        |
| S2  | notfound  | 404 — an event key nobody declares                                                                                                                                                                                    |
| S3  | forbidden | 403 — an admin without `notifications:manage`                                                                                                                                                                         |
| S4  | unauth    | 401 — no cookie                                                                                                                                                                                                       |
| L1  | locale    | 🔴 200 with `Accept-Language: fa` — the event's `label` in Persian, with its `labelKey`; the PATCH echo answers the same and the row keeps the English word (`test/endpoint/admin/notification-event-labels.test.ts`) |
