---
id: PUT /admin/report-schedules/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/report-schedules.test.ts
dependsOn:
  - POST /admin/report-schedules/
settings:
  - reports_timezone
i18n: n/a
notes: "A full rewrite, not a patch: every gate that ran on creation runs again, and the next firing is re-armed from now so a moved send time does not deliver once more at the old one."
---

# PUT /admin/report-schedules/{id} — scenarios

- **Auth:** admin (no route permission — gated per report, one layer in)
- **Test:** `test/endpoint/admin/report-schedules.test.ts`

## Why it is a PUT and why that matters

The body is the whole schedule: `name`, `reportKey`, `cadence` and `recipientIds` are all required, and
a partial body is a 400. That is not stylistic. An edit that could change the report key while
inheriting the rest — or change the audience while inheriting the report — is the shape in which a gate
gets skipped, and `assertWritable` runs on the **new** body exactly as it ran on creation: the report
must exist, the caller must be permitted to run it, the filters must be declared by it, and every
recipient must be permitted too.

The recipients are replaced wholesale (`deleteMany` then `create`), which is the same statement: the
audience the request names is the audience, not a merge with whoever was there before.

## The next firing is re-armed from now

`nextRunAt` is recomputed on every edit rather than kept. An operator who moved the send time from
seven to nine means nine, and a stale `nextRunAt` would deliver once more at seven first — the sort of
thing that is noticed as "it sent twice" a day later, by which time the cause is invisible.

The recomputation goes through the same calendar chain a firing resolves, so the stated next run and the
delivered labels cannot disagree.

## An edit can collide, and the collision names the other schedule

The duplicate signature is checked against every other schedule in the organisation, excluding this one
— so an edit that happens to reproduce a colleague's schedule is a 409 naming it, while re-saving a
schedule unchanged is not a conflict with itself.

## Scenarios

| #   | Given / When                                                                                 | Then                                                                                                                                      | Class      |
| --- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | A rewrite changing the name, the cadence and the audience                                    | 200 with all three changed, the old recipient gone, and `nextRunAt` recomputed                                                            | round-trip |
| S2  | A rewrite moving `sendAtMinute` later the same day                                           | 200 whose `nextRunAt` is the new time, not the old one — re-armed from now                                                                | round-trip |
| S3  | A partial body — `{ name }` alone                                                            | 400 `REQUEST_VALIDATION` naming the missing required fields: this is a rewrite, not a patch                                               | validation |
| S4  | A rewrite pointing at a report the caller may not run                                        | **404** (the create's gate runs again on the edit, and it hides since #998), and the stored row unchanged                                 | notfound   |
| S5  | A rewrite adding a recipient who may not run the report                                      | 400 naming every such recipient, and the stored audience unchanged                                                                        | validation |
| S6  | A rewrite that reproduces another schedule's signature                                       | 409 naming that schedule; re-saving this one unchanged is **not** a conflict with itself                                                  | conflict   |
| S7  | A rewrite of a schedule in another organisation, and of an id that does not exist            | 404 both times, the same envelope (403 `report_schedule.of_another_organization` where the caller reads its report in every organisation) | ownership  |
| S8  | A rewrite of a schedule whose report has left the registry                                   | 404 even for the creator — an edit needs the report it no longer has (#737)                                                               | edge       |
| S9  | No cookie; a garbage token; a signed-in customer                                             | 401, 401, 403, with no `details.fields`                                                                                                   | unauth     |
| S10 | 🔒 A rewrite adding a recipient who holds the right only outside the schedule's organisation | 400 `report_schedule.recipient_not_permitted`: the same rule as the create's S13, through the same check (**F-081**)                      | ownership  |

**Not applicable.** `list` — not a collection. `notfound` beyond S7/S8 — there is one id. `pii`,
`locale`, `feature-gate`, `ratelimit` — as the POST document states.
