---
id: POST /admin/imports/jobs/{id}/cancel
auth: admin
feature: "—"
test: test/endpoint/admin/import-cancel.test.ts
dependsOn:
  - POST /admin/imports/jobs/{id}/preview
  - POST /admin/imports/jobs/{id}/apply
  - POST /admin/auth/login
settings: []
i18n: n/a
notes: "`cancelled: true` means asked, not stopped: the job says how the run ended."
perf:
  notBenchable: "it marks a running job once; every later request of a load test measures the refusal to mark it again"
---

# POST /admin/imports/jobs/{id}/cancel — scenarios

- **Auth:** admin · **Permission:** none beyond the job being the caller's own
- **Test:** `test/endpoint/admin/import-cancel.test.ts`

## Three runs, three endings

The run reads the mark every 200 rows, in the write that records its progress. What a stop leaves depends
on what the run had been allowed to keep. A preview keeps nothing, so the job goes back to `QUEUED`. An
all-or-nothing apply is one transaction, so it rolls back and the job is `FAILED`. A best-effort apply has
committed row by row, so those rows stay, the ledger names them, and the job is `READY` with
`cancelled: true` in its result.

No right to import is asked. An operator whose right was taken away may still stop what they started.

## Scenarios

| #   | Given / When                                                   | Then                                                                                                                             | Class       |
| --- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| S1  | 🔴 A preview running in the worker is stopped, with two clicks | 200 `cancelled: true` twice, one audit row; the job is `QUEUED` with a reason, and can be previewed again                        | happy       |
| S2  | 🔴 An all-or-nothing apply is stopped                          | Nothing is written; `FAILED` with `transfer.import.cancelled`; the token stays spent; the job can be previewed and applied again | round-trip  |
| S3  | 🔴 A best-effort apply is stopped                              | The rows of its first batch stay and are in the ledger; `READY`, `importResult.cancelled: true`                                  | round-trip  |
| S4  | 🔴 Stopped before the worker took it, by the exports' route    | No row is tried                                                                                                                  | conflict    |
| S5  | 🔴 An apply running in a request is stopped from another tab   | That request answers 409 `transfer.import.cancelled`                                                                             | conflict    |
| S6  | Asked during the last row of a best-effort run                 | The run is whole and its result does not say `cancelled`                                                                         | side-effect |
| S7  | An uploaded, previewed or finished job                         | 200 `cancelled: false`; the job is unmarked, so its next run is not stopped                                                      | conflict    |
| S8  | Another operator's job; an id that never existed               | 404 for both                                                                                                                     | ownership   |
| S9  | No session; a signed-in customer                               | 401; 403                                                                                                                         | unauth      |

**Not applicable.** `validation`: no body, and the path parameter is a bare string. `feature-gate`: not
behind a flag. `locale`: no translatable content. `list`: a single row. `pii`: the answer is a boolean.
`ratelimit`: not rate-limited.
