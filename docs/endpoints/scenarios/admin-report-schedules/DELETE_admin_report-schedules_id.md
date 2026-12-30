---
id: DELETE /admin/report-schedules/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/report-schedules.test.ts
dependsOn:
  - POST /admin/report-schedules/
settings: []
i18n: n/a
notes: "Its firing history goes with it — which is the argument for switching a schedule off instead, and the reason both endpoints exist."
---

# DELETE /admin/report-schedules/{id} — scenarios

- **Auth:** admin (no route permission — gated per report, one layer in)
- **Test:** `test/endpoint/admin/report-schedules.test.ts`

## Delete destroys the record; off keeps it

The runs cascade with the schedule. That is the whole difference between this endpoint and
`PATCH /{id}/enabled`, and it is why the route says so in one line: an operator who wants the deliveries
to stop almost always wants the record of what was being delivered to survive, and the two intentions
are one click apart.

So the scenarios assert both halves: the row is gone **and** its runs are gone, because a delete that
left orphaned run rows would be a slower version of the same mistake.

## A dangling schedule can be deleted by its creator

Deleting is one of the three row-only operations (#737): reading, switching off and deleting need only
the schedule, so a report that has been retired does not leave its schedules unremovable. Everyone else
still gets a 404.

## Scenarios

| #   | Given / When                                               | Then                                                                                                                                                            | Class      |
| --- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | A schedule with two firings in its history                 | 204 with an empty body; the row is gone **and** both run rows are gone                                                                                          | round-trip |
| S2  | The same id deleted twice                                  | 204 then 404 — the second call reports that it did nothing                                                                                                      | notfound   |
| S3  | An id that does not exist, and one that is not cuid-shaped | 404 both, the same envelope                                                                                                                                     | notfound   |
| S4  | A schedule for a report the caller may not run             | 404, and the row survives                                                                                                                                       | forbidden  |
| S5  | A schedule in another organisation                         | 404, and the row survives (403 `report_schedule.of_another_organization` where the caller reads its report in every organisation) — asserted separately from S4 | ownership  |
| S6  | A dangling schedule, by its creator                        | 204 — the row-only operation that makes a retired report's schedules removable (#737)                                                                           | edge       |
| S7  | The same dangling schedule, by a colleague                 | 404, and the row survives                                                                                                                                       | forbidden  |
| S8  | No cookie; a garbage token; a signed-in customer           | 401, 401, 403, and the row survives                                                                                                                             | unauth     |

**Not applicable.** `validation` — one path parameter; anything unusable is S3. `conflict` — nothing to
collide with. `list`, `locale`, `pii` — no body at all. `feature-gate`, `ratelimit` — none declared.
