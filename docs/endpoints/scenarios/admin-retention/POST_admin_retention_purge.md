---
id: POST /admin/retention/purge
auth: admin
feature: "—"
test: test/endpoint/admin/retention-purge-now.test.ts
dependsOn:
  - GET /admin/retention/dry-run
  - POST /admin/auth/login
settings:
  - security_log_retention_days
i18n: error messages only
notes: "The scheduled purge, on demand. It calls the same function the schedule's worker calls and takes the same lock, so it can neither take more than the dry run reported nor run beside the schedule."
perf:
  notBenchable: "it deletes production rows; its cost is the volume overdue, not a property of the endpoint"
---

# POST /admin/retention/purge — purge now

An operator who has read the dry run (`GET /admin/retention/dry-run`) can run the purge without waiting
for the schedule (#134). It is `runAllPurgeJobs`, the function the repeatable sweep calls, so the
windows, the predicates and the per-job `retention.purge` audit rows are the schedule's; this route adds
one `retention.purge_now` row that says who asked and what the whole run took.

- **Gate.** `settings:manage` (the capability the report and the dry run sit behind) and a **fresh**
  step-up whatever the instance's 2FA policy says: it deletes rows and the delete is not undone.
  Missing step-up is `403 STEP_UP_REQUIRED`, so the client knows to ask for one.
- **The instance's, not a company's.** An operator acting in another organisation is `403`
  `retention.purge_is_the_instances`; the windows and the tables are the instance's.
- **One at a time.** The route and the schedule take the lock `retention:purge`. A second caller is
  `409` `retention.purge_running` and deletes nothing; a scheduled sweep that meets the lock is skipped
  and logs it. The lock has a lifetime (30 minutes) so a crashed holder frees it by not being there.

## Scenarios

| #   | Given / When                                                  | Then                                                                                                                |
| --- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| S1  | a guest                                                       | 401                                                                                                                 |
| S2  | a signed-in customer; an operator without `settings:manage`   | 403 both, nothing deleted                                                                                           |
| S3  | 🔴 an operator without a fresh step-up, with an overdue row   | 403 `STEP_UP_REQUIRED`; the row is still there                                                                      |
| S4  | 🔴 an operator with a fresh step-up, with an overdue row      | 200; `rows` names the job and `deleted: 1`; `totalDeleted` is the sum; a `retention.purge_now` audit row names them |
| S5  | an overdue and a fresh row, then the scheduled sweep          | the fresh row survives the purge-now; the sweep takes what remains — the same predicate                             |
| S6  | 🔴 the lock held by another purge                             | 409 `retention.purge_running`; the row is still there; free again, the same call is 200                             |
| S7  | the schedule's sweep while an operator's purge holds the lock | the sweep returns without deleting                                                                                  |
| S8  | an operator acting in a company                               | 403 `retention.purge_is_the_instances`, nothing deleted                                                             |
| S9  | 🔴 a job of the run fails                                     | 500; `retention.purge_now` is written with `failed: true` and who asked                                             | side-effect |

**Not applicable.** `validation` — no body, query or path parameter. `notfound` — no identifier.
`ownership` — instance-wide. `feature-gate` — the capability gates it.
