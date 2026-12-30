---
id: PATCH /admin/report-schedules/{id}/enabled
auth: admin
feature: "—"
test: test/endpoint/admin/report-schedules.test.ts
dependsOn:
  - POST /admin/report-schedules/
settings: []
i18n: n/a
notes: "🔴 Off and on are not symmetrical: switching off is a row-only operation the creator may always do, and switching ON re-arms the firing, so it needs the report the schedule names."
---

# PATCH /admin/report-schedules/{id}/enabled — scenarios

- **Auth:** admin (no route permission — gated per report, one layer in)
- **Test:** `test/endpoint/admin/report-schedules.test.ts`

## Off keeps everything, and records itself

Switching a schedule off keeps the row, its audience and its whole firing history, and writes
`disabledAt` and `disabledReason` — "switched off by an operator". That is the endpoint's reason to
exist: _a schedule that simply went quiet is the absence nobody notices_. Deleting it would answer the
same immediate need and destroy the record of what had been going out and to whom.

The same two columns are what a **firing** writes when it disables a schedule because the creator lost
the report's permission, so "why did this stop" has one place to look and two possible answers, each in
its own words.

## 🔴 On is not the mirror of off

Switching off touches only the row. Switching **on** re-arms `nextRunAt`, so it needs the schedule's
report to exist: arming a schedule for a report that has left the registry would queue a firing that
cannot execute, which looks live in the panel and is worse than an obviously dangling row.

So the same endpoint answers 200 for `{ enabled: false }` and 404 for `{ enabled: true }` on the same
schedule, for the same caller. It looks like an inconsistency and it is the opposite: the asymmetry is
the reason a creator can always tidy up, and can never accidentally arm something that cannot run.

## Scenarios

| #   | Given / When                                                      | Then                                                                                                                                          | Class      |
| --- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | `{ enabled: false }` on a live schedule                           | 200 with `isEnabled: false`, `disabledAt` set and `disabledReason` naming an operator; the row and its runs survive                           | round-trip |
| S2  | `{ enabled: true }` on a schedule that was off                    | 200 with `isEnabled: true`, `disabledAt` and `disabledReason` cleared, and `nextRunAt` re-armed                                               | round-trip |
| S3  | `{ enabled: false }` twice                                        | 200 both times — idempotent, and the second does not invent a second reason                                                                   | edge       |
| S4  | `{}`; `{ enabled: "yes" }`; `{ enabled: false, why: "x" }`        | 400 `REQUEST_VALIDATION` each — the body is exactly one boolean                                                                               | validation |
| S5  | `{ enabled: false }` on a dangling schedule, by its creator       | 200 — a row-only operation, which is what makes the panel able to tidy up (#737)                                                              | edge       |
| S6  | `{ enabled: true }` on that same dangling schedule                | 🔴 404 — arming it would queue a firing that cannot run                                                                                       | edge       |
| S7  | A schedule for a report the caller may not run                    | 404, not 403                                                                                                                                  | forbidden  |
| S8  | A schedule in another organisation, and an id that does not exist | 404 both, asserted separately from S7 (403 `report_schedule.of_another_organization` where the caller reads its report in every organisation) | ownership  |
| S9  | No cookie; a garbage token; a signed-in customer                  | 401, 401, 403                                                                                                                                 | unauth     |

**Not applicable.** `conflict` — a toggle has no uniqueness to violate. `list`, `locale`, `pii`,
`feature-gate`, `ratelimit` — as the POST document states.
