---
id: GET /admin/report-schedules/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/report-schedules.test.ts
dependsOn:
  - POST /admin/report-schedules/
settings: []
i18n: n/a
notes: "404, never 403: a schedule's filters and its audience describe an aggregate the caller has no access to, so its existence is not theirs to learn."
---

# GET /admin/report-schedules/{id} — scenarios

- **Auth:** admin (no route permission — gated per report, one layer in)
- **Test:** `test/endpoint/admin/report-schedules.test.ts`

## One answer for three different refusals

`requireOwnSchedule` answers 404 when the schedule belongs to another organisation, when its report is
not in the registry (unless the caller created it), and when the caller may not run its report. Three
distinct facts, one indistinguishable answer — and that is the point: a 403 on the third would confirm
that a schedule exists for a report whose very name the catalogue withheld.

🔴 **Asserting that needs the branches kept apart.** The other-organisation case and the
no-permission case both produce a 404, so a single test proves whichever branch it happens to reach —
and a comment claiming one while the fixture exercises the other is a test that would survive the
deletion of the branch it names. That exact mistake was found in the neighbouring export-schedule
bundle (T30.157), where a case commented as the cross-organisation check asserted the permission
branch. So the scenarios below build them separately: same organisation and a missing grant, then the
same grant and another organisation.

## The dangling schedule is readable by its creator (#737)

When the report has left the registry no permission can be evaluated at all — the permission is declared
_by_ the report. Reading, switching off and deleting therefore fall back to the **creator**, so that
somebody can see what they are about to remove; every other caller still gets the 404. Switching one
back **on** is refused even for the creator, because arming a schedule for a report that does not exist
would queue a run that cannot execute, which looks live and is worse than the dangling row.

## Scenarios

| #   | Given / When                                                               | Then                                                                                                                                                                                                         | Class     |
| --- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- |
| S1  | A schedule the caller created, for a report they may run                   | 200 with the whole row: cadence, filters, recipients by account and address, creator, `nextRunAt`                                                                                                            | happy     |
| S2  | A schedule created by a colleague for a report the caller may run          | 200 — the gate is the report, not the authorship                                                                                                                                                             | happy     |
| S3  | Same organisation, a report the caller may **not** run                     | 404 in the standard envelope                                                                                                                                                                                 | forbidden |
| S4  | Same grant, a schedule in **another organisation**                         | 404 — asserted separately from S3, so neither can pass for the other                                                                                                                                         | ownership |
| S5  | An id that does not exist, and one that is not cuid-shaped                 | 404 both times, byte-identical to S3 and S4's envelope (AC 10)                                                                                                                                               | notfound  |
| S6  | A schedule whose report has left the registry, read by its creator         | 200 — so they can see what they are about to switch off or delete (#737)                                                                                                                                     | edge      |
| S7  | The same dangling schedule read by a super-admin who did not create it     | 404 — the fallback is the creator, not the organisation                                                                                                                                                      | forbidden |
| S8  | No cookie; a garbage token; a signed-in customer                           | 401, 401, 403                                                                                                                                                                                                | unauth    |
| S9  | A schedule with a FAILED firing after a SENT one, and one that never fired | `lastRun` is the newest finished firing (`status`, `finishedAt`, `errorKey` `report_schedule.run_failed`, `reason`, `delivered`, `refused`); `null` before the first; a PENDING row is not an outcome (#134) |

**Not applicable.** `validation` — the only input is a path parameter, and anything unusable is S5's 404. `conflict`, `round-trip` for a write — this endpoint writes nothing. `list` — one object. `pii` —
see the POST document: the addresses are the feature. `locale`, `feature-gate`, `ratelimit` — none
declared.
