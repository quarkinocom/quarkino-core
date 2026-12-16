---
id: POST /admin/reports/{key}/export
auth: admin
feature: "—"
test: test/endpoint/admin/reports.test.ts
dependsOn:
  - GET /admin/reports/{key}
settings: []
i18n: error messages only
notes: "Always 202 — never a file. The job is polled, cancelled and collected through /admin/exports/*, because a report export is an export and there is one export mechanism."
perf:
  notBenchable: "enqueues and returns; the work happens in a worker, so the number would measure the insert"
---

# POST /admin/reports/{key}/export — scenarios

- **Auth:** admin · **Permission:** the report's own, plus `<resource>.personal.export` for a personal column
- **Depends on:** `GET /admin/reports/{key}`
- **Test:** `test/endpoint/admin/reports.test.ts`

## Existing coverage, which is thorough

`test/integration/report-export.test.ts` owns the personal-column gate and covers it against a
report registered for the purpose: omitting `columns` yields the impersonal set, naming a personal
column without the right is refused rather than dropped, taking one without a `reason` is refused,
the disclosure gets its own audit entry, and an unknown column is a 400 distinct from the personal
refusal. None of that is repeated here.

That file also records the trap it had to work around, which is worth carrying: a role granting
`users:manage` **also** holds `personal_data:export`, so an operator minted the obvious way cannot
make a "without the personal permission" assertion at all. The test mints the actor deliberately.

## 🔴 The same report, two URLs, two different answers — and neither is reachable

`GET /admin/reports/{key}?format=csv` passes `columns: null` and **drops** the personal columns for
an operator who may not see them:

> The columns this caller may see. An operator without the personal permission gets the impersonal
> set rather than a refusal — this URL has always simply returned a file.

`POST /admin/reports/{key}/export` with `columns: ["…","email"]` **refuses**. Silently dropping and
loudly refusing are opposite answers to one question, and each is right for its own URL: the run
endpoint is a legacy file URL that must keep returning a file, the export endpoint is an explicit
request for named columns.

The pair was going to be scenario 5. It cannot be written, and finding out why is the more useful
result.

`people.customer_value` is the only shipping report with a personal column. It declares
`permission: "users.report"` and `personalColumnPermission: "users.export"` — both actions on the
`users` resource, and `users:manage` is the only capability that reaches it, with `MANAGE`, which is
every action. **No role holds `users.report` without `users.export`.** An actor either cannot run
the report at all, or runs it and sees the email. So there is no operator for whom the two URLs
answer differently, and no operator the gate applies to.

Measured, not reasoned: an admin minted with exactly `users:manage` lists the report as runnable and
gets `Email` in the CSV header.

`report-export.test.ts` proves the gate works — and proves it against a report **it registers for
the purpose**, whose `personalColumnPermission` is the three-segment `users.personal.export` that no
wildcard grants. Its own comment says it had to, because the least-privileged role granting
`users:manage` also holds `personal_data:export`. The mechanism is real, well tested, and on the
only real report that declares it, never fires.

Scenario 5 therefore records the behaviour with an assertion written to speak when the premise
changes, and the finding is on #956.

## Scenarios

| #   | Class  | Scenario                                                | Expect                                                                                       |
| --- | ------ | ------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| 1   | 202    | a plain export                                          | 202 with `job.id`, a `TransferJob` row `direction: EXPORT`, and `transfer.requested` audited |
| 2   | 202 🔴 | the round trip                                          | the job id answers on `GET /admin/exports/jobs/{id}` — the two surfaces are one mechanism    |
| 3   | 404 🔴 | an actor without the report's permission                | **404, as an unknown key gets** (#998), and **no job row written**                           |
| 4   | 400    | a filter the report does not declare                    | 400 naming the filter                                                                        |
| 5   | 200 🔴 | the personal column on the one real report that has one | every actor who may run it sees `Email` — the gate is correct and unreachable (#956)         |
| 6   | 404    | an unregistered key                                     | 404                                                                                          |
| 7   | 401    | no cookie                                               | 401                                                                                          |
| 8   | 400    | `columns` with 201 entries                              | 400 — every request input is bounded (#532)                                                  |

## 🔴 On scenario 3

A refusal that still enqueues the job has leaked the work and the row; it has to happen before
`requestReportExport`. Asserting the status alone cannot tell the two apart, so the scenario counts
`TransferJob` rows for this definition key before and after.

The refusal itself moved from 403 to 404 in wave 4 (#998): an export request is a run by another
name, and it must not confirm a key `GET /admin/reports` withheld. The WORKER still answers
`transfer.export_forbidden` when a requester loses the permission between the request and the run —
that is their own job, on a key they were permitted to use, and it is the one refusal an operator can
act on.
