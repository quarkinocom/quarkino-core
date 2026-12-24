---
id: GET /admin/audit-logs/
auth: admin
feature: n/a
test: test/endpoint/admin/audit-logs.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "AC 2 is a claim about routes that do NOT exist, so it is asserted by enumeration: eight write requests as a super admin must all be 404, not 401 or 403."
---

# GET /admin/audit-logs/ — reading the trail

- **Auth:** admin (`audit.list`) · **Feature:** none
- **Test:** `test/endpoint/admin/audit-logs.test.ts`

## Already covered elsewhere

`test/integration/admin-audit.test.ts` (T4.15) proves that a deactivation, a setting create and a
role change each record one row with actor, action and target; the date-range bound; the refusal of
an undeclared sort; that the trail names the actor rather than only their id (#545); the tombstone
once that actor is erased; newest-first ordering with filters; pagination; and the 401/403 pair.

## AC 2, and how you assert an absence

> The audit log is append-only through the API: there is no write endpoint, and its entries are
> readable only with the documented capability.

The second half is an ordinary 403. The first is a claim about routes that do not exist, and there
is only one honest way to check it: ask for each of them as the most privileged actor available and
require **404**. A 401 or a 403 would mean the route exists and is merely guarded — which is a
different and much weaker property, because a guard can be widened by a role change while a missing
route cannot.

S1 enumerates `POST`, `PUT`, `PATCH` and `DELETE` against both the collection and an entry, with a
failure message naming the consequence. Measured: adding a `DELETE /:id` to the route file reddens
it with _"DELETE /admin/audit-logs/ answered 204; a write route on the audit log would be a way to
edit the record of what happened"_.

Written as a loop so that a write route added later fails here rather than being noticed in review.

## Bounded, and refused rather than clamped

S3 asks for `pageSize=100000` and gets a 400. That is the stronger of the two possible bounds: a
caller who asked for a hundred thousand rows and received a hundred with a 200 has no way to know
their request was not honoured, and will page through the log believing they have seen it all.

## Scenarios

| #   | Class        | Expect                                                                                                                                                                                                                                                                                                                             |
| --- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | forbidden 🔴 | 404 — eight write requests, none of which is a route                                                                                                                                                                                                                                                                               |
| S2  | list         | 200 — the trail reads back, newest first                                                                                                                                                                                                                                                                                           |
| S3  | validation   | 400 — an oversized page is refused, not clamped                                                                                                                                                                                                                                                                                    |
| S4  | forbidden    | 403 — an admin without the audit capability                                                                                                                                                                                                                                                                                        |
| S5  | unauth       | 401 — no cookie                                                                                                                                                                                                                                                                                                                    |
| S6  | list 🔴      | 200 — `targetId` answers the entries about one record, in the reader's reach; `test/endpoint/admin/audit-log-entry.test.ts`                                                                                                                                                                                                        |
| L1  | locale       | 🔴 200 with `Accept-Language: fa`, then `en` — each row gains `actionLabel`, its action's name in Persian, then English, and `actionLabelKey`; a `bulk.<resource>.<action>` row is named by its bulk action; an action nothing declares answers its key, `actionLabelKey` null (`test/endpoint/admin/audit-action-labels.test.ts`) |
