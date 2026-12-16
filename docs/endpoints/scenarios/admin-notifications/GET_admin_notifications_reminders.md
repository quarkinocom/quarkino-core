---
id: GET /admin/notifications/reminders/
auth: admin
feature: "—"
permission: notifications.list
test: test/endpoint/admin/notification-reminders.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "The reminders an enabled module defines, each shipped switched off. A catalogue the code declares, so never paginated."
---

# GET /admin/notifications/reminders/ — scenarios

- **Auth:** admin · **Permission:** `notifications.list` (from `notifications:manage`)
- **Test:** `test/endpoint/admin/notification-reminders.test.ts`

## Rows an operator owns, with no way to reach them

A reminder is a message that sends itself when something has waited long enough: an unpaid order, a
basket left behind, a customer who stopped buying, a hold about to lapse. Its copy and its wiring are
the code's, and its reference data converges them on every upgrade. Whether it is on, at which
offsets, and how many per scan are the operator's, and every one ships **off**: a shop that upgrades
has not decided to start writing to its customers on a timer.

Until #1333 no route read or wrote those rows, so on an instance nobody had edited in the database
no scheduled reminder could ever be on. This is the read.

## Only what can run here

A reminder is listed while an enabled unit runs its scanner. One of a module that is switched off
keeps its row and its settings for when the module is back, and is not offered meanwhile (S3), the
rule the event registry beside it follows (M72 T72.3).

`usesOffsets` is false for a reminder that keeps its own timing: the hold reminder reads the shop's
notice setting, so it can be switched and has no offsets to set (S2).

| #   | Given / When                                     | Then                                                                           | Class    |
| --- | ------------------------------------------------ | ------------------------------------------------------------------------------ | -------- |
| S1  | a fresh instance                                 | 200; the four reminders by key, every one off; nothing but `reminders`         | happy    |
| S2  | the same list                                    | the hold reminder says `usesOffsets: false` with no offsets; the others `true` | happy    |
| S3  | a row whose trigger no enabled unit scans        | not listed; reading or setting it is a 404                                     | notfound |
| S4  | a guest; an admin without `notifications:manage` | 401; 403                                                                       | unauth   |

**Not applicable:** `validation` (no parameter, no query), `conflict`, `feature-gate` (S3 is how a
disabled module's reminders are seen to be absent), `locale` (the labels are the definition's own,
in the language the code ships them), `list` (never paginated: bounded by what the code declares),
`round-trip` (a read), `ownership` (the definitions are the instance's, like the events), `pii`.
