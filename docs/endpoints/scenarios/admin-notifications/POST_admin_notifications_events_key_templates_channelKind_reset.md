---
id: POST /admin/notifications/events/{key}/templates/{channelKind}/reset
auth: admin
feature: n/a
test: test/endpoint/admin/notification-templates.test.ts
dependsOn:
  - PUT /admin/notifications/events/{key}/templates/{channelKind}
settings: []
i18n: the fallback-locale row is REWRITTEN; a translation row is DELETED so the locale falls back
notes: "One route, two operations. AC 2's second clause — resetting a template nobody customised — holds only because seeding is eager, and the scenario says so."
---

# POST /admin/notifications/events/{key}/templates/{channelKind}/reset — back to the shipped copy

- **Auth:** admin (`notifications.create` ← `notifications:manage`) · **Feature:** none
- **Test:** `test/endpoint/admin/notification-templates.test.ts`

## Already covered elsewhere

M11 T11.3 proves that a customised template resets back to the default. Referenced.

## One route, two operations

The fallback-locale row is the code-managed base and is **rewritten** to the shipped copy. A
translation row is an override and is **deleted**, so the locale falls back to the base rather than
being pinned to a stale copy of it.

S3 is the branch M11 does not reach. It saves a Persian translation, resets that locale, asserts the
row is gone, asserts `fallsBack: true` in the response, and asserts the base row was **not** touched
— a reset of one locale rewriting another's copy would be a data loss nobody would look for.

## AC 2's second clause, and the condition it rests on

> An event whose template was never customised resets to the same content.

It does. It holds because `syncNotificationEvents` seeds a row for every declared event, so the
fallback-locale branch always finds one to rewrite. That branch throws a 404 when it does not, which
is the right answer to a genuinely missing row and the wrong one to an untouched template.

S2 pins it. If seeding ever became lazy, this endpoint would start 404ing on exactly the templates an
operator has never touched, and the scenario names that dependency rather than leaving the pass to
look unconditional.

## Scenarios

| #   | Class              | Expect                                                                  |
| --- | ------------------ | ----------------------------------------------------------------------- |
| S1  | happy · round-trip | 200 — an edit is undone and `isCustomized` comes off                    |
| S2  | happy              | 200 — resetting an untouched template is a no-op, not an error          |
| S3  | round-trip         | 200 — a translation is deleted, the base is untouched, `fallsBack` true |
| S4  | notfound           | 404 — an event key nobody declares                                      |
| S5  | forbidden          | 403 — the edit survives                                                 |
| S6  | unauth             | 401 — no cookie                                                         |
