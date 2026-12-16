---
id: GET /admin/notifications/events/{key}/templates/{channelKind}
auth: admin
feature: n/a
test: test/endpoint/admin/notification-templates.test.ts
dependsOn:
  - GET /admin/notifications/events/{key}
settings: []
i18n: the locale is a query parameter; the fallback-locale row is the code-managed base
notes: "The variable list handed to the editor includes the ambient `siteName`. This is a SECOND write-point's read side — the template surface validates the key and the kind itself rather than trusting the routing surface to have done it."
---

# GET /admin/notifications/events/{key}/templates/{channelKind} — the editor's copy

- **Auth:** admin (`notifications.view` ← `notifications:manage`) · **Feature:** none
- **Test:** `test/endpoint/admin/notification-templates.test.ts`

## Already covered elsewhere

M11 T11.3 proves the template comes back with its declared variables. Referenced.

## Two write points, two validations, on purpose

`requireEvent` here duplicates what `requireEventKind` does on the routing surface, and the service
comment says why:

> the template surface has its own, deliberately, because asserting it once and hoping is how the
> second write path acquires a gap.

S2 and S3 exercise this surface's own copy — an unknown key is a 404, and a registered kind the event
does not route to is a 400 — rather than assuming the routing document's scenarios cover it.

## Scenarios

| #   | Class      | Expect                                                                 |
| --- | ---------- | ---------------------------------------------------------------------- |
| S1  | happy      | 200 — the variable list includes the ambient one; `isCustomized` false |
| S2  | notfound   | 404 — an event key nobody declares                                     |
| S3  | validation | 400 — a registered kind this event does not route to                   |
| S4  | validation | 400 — the audience is required and constrained                         |
| S5  | forbidden  | 403 — an admin without `notifications:manage`                          |
| S6  | unauth     | 401 — no cookie                                                        |
