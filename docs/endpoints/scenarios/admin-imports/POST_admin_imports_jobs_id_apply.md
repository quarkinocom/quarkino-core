---
id: POST /admin/imports/jobs/{id}/apply
auth: admin
feature: "—"
test: test/endpoint/admin/imports.test.ts
dependsOn:
  - POST /admin/imports/jobs/{id}/preview
  - POST /admin/auth/login
settings: []
i18n: n/a
notes: "Until this bundle, no test reached this route at all — the engine was driven at the service and the endpoint's own decisions were untested."
perf:
  notBenchable: "each request consumes a single-use nonce and writes production rows; the second request of a load test measures the refusal"
---

# POST /admin/imports/jobs/{id}/apply — scenarios

- **Auth:** admin · **Permission:** none beyond the job being the caller's own, plus the nonce
- **Test:** `test/endpoint/admin/imports.test.ts`

## 🔴 No test reached this route before this bundle

`applyImport` is exercised thoroughly in `import-apply.test.ts` — **"leaves the database PROVABLY
unchanged when one row is invalid"**, **"applies the good rows, reports the bad, and the counts
match the database"**, **"skips rows an earlier run committed"** — and every one of those calls the
**service** with a hand-parsed file. Grep the suite for the URL and it does not appear.

That matters because two of this bundle's acceptance criteria are decisions the **controller** makes
and the service does not: spending the nonce, and choosing the default mode. Both were implemented
and neither was asked of anything.

## The file applied is the file previewed, by construction

The token names the job and the job names its own upload, so there is no way to present this token
beside a different file. That is worth stating because the alternative design — a token that travels
with a file — needs a comparison, and a comparison can be wrong.

## 🔴 The default is the safer of the two, and the consequence is the assertion

Omitting `mode` gives all-or-nothing: one bad row undoes the whole run. An operator who did not think
about it gets the option that cannot half-apply a spreadsheet.

S2 reads `mode` back off the response, which is what a client would do. S3 asserts the **consequence**
— a two-row file with one bad row leaves the good row unwritten — because a test that only read the
field back would pass against an apply that reported a mode it did not use. Flipping the controller's
default reddens both.

## 🔴 The nonce confirms exactly one apply, and only if the applies are sequential — #1003

S1 asserts the second presentation of a spent token is refused, and it holds.

It does not hold under concurrency, and S4 is `skip`ped with the issue linked. The nonce is spent
**after** the apply, in a separate update, with no claim taken on the job first — so two simultaneous
requests carrying one token both read a job whose `previewTokenHash` is still set, both pass
`checkPreview`, and both apply the file. Measured against `main` through these routes: both answered
200, and the second re-executed the whole file.

The damage looked small only because the redirect importer's match rule found the row the first run
had just created. That is a property of each importer, not of this endpoint.

The codebase already has the fix one directory over: the export runner takes a **claim**, not an
update, with the comment "two runners building one export would both write an object". The same shape
applies here and is not used. The scenario is written and skipped rather than weakened, so it turns
green the day the spend becomes a conditional write taken before the apply.

## Scenarios

| #   | Given / When                                                                                                                                                               | Then                                                                                                                                                                                                                         | Class              |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | 🔴 A previewed job is applied, then the same token is presented again                                                                                                      | 200 with `created: 1`; the row exists with the values the file carried; the second attempt is 400 and applies nothing; the job is READY with the nonce and its expiry both cleared                                           | round-trip         |
| S2  | 🔴 `mode` omitted                                                                                                                                                          | The response says `all_or_nothing`                                                                                                                                                                                           | happy              |
| S3  | 🔴 `mode` omitted, on a file with one good row and one refused by the open-redirect validator                                                                              | `abortedWithoutWriting` is true and the good row is absent — the consequence of the default, not the field                                                                                                                   | happy              |
| S4  | 🔴 **SKIPPED (#1003)** — two applies fired simultaneously with one token                                                                                                   | Exactly one succeeds and one is refused. Today both succeed                                                                                                                                                                  | conflict           |
| S5  | No `previewToken`; a token that was never minted                                                                                                                           | 400 `REQUEST_VALIDATION` naming the field; 400; nothing applied                                                                                                                                                              | validation         |
| S6  | 🔴 Another operator's job, presented with a token that is genuinely valid for it                                                                                           | 404, byte-identical to an id that never existed, and nothing applied — holding a valid token for somebody else's job changes nothing                                                                                         | ownership          |
| S7  | No session; a signed-in customer                                                                                                                                           | 401; 403                                                                                                                                                                                                                     | unauth             |
| S8  | 🔴 An operator whose grant was revoked after the preview applies with the valid token (F-075)                                                                              | 404 `transfer.unknown_definition`; the job is still `PREVIEWED` with the same token hash and expiry, nothing written; once the right is back the SAME token applies 200                                                      | forbidden          |
| S9  | `?background=true` with the preview's token (`test/integration/import-divisions.test.ts`, "runs in the worker")                                                            | 202 `{ status: RUNNING }`, one worker job queued with one attempt; after it, the job is READY with `progress: 100` and `importResult` (mode, counts, `skips`)                                                                | happy · round-trip |
| S10 | A re-import whose rows are all skipped (`test/integration/import-divisions.test.ts`, "re-importing")                                                                       | 200; `skips` gives each row's number, `transfer.import.division.skip.unchanged` and its column                                                                                                                               | happy              |
| S11 | 🔴 A customers row that changes a name and carries an address the customer made (`test/integration/import-customers.test.ts`)                                              | `updated: 1`; the row in `kept` with its reason and `action: "update"`, whole in `keptCounts`; the preview says the same                                                                                                     | happy              |
| S11 | 🔴 A places file of more than 2,000 rows, all-or-nothing, with and without `acknowledgeBlocking=true` (`test/integration/import-divisions.test.ts`, "make customers wait") | 409 `transfer.import.division.blocking_apply`, in the request and with `background=true`, nothing written and the job still `PREVIEWED`; with the acknowledgement the SAME token applies 200; `best_effort` is never refused | conflict           |

**Not applicable.** `forbidden` — a job that is not yours is S6's 404. `notfound` is folded into S6.
`feature-gate` — not behind a flag. `locale` — failures travel as message keys. `list` — a single
result object. `pii` — the response carries counts. `ratelimit` — bounded at twelve per minute per
operator, looser than the upload because it cannot be used to feed the parser; asserted on the upload
document, which shares the key generator.

## The right is asked again, before the token is spent (F-075)

`runnableImporter` runs before `checkPreview` and before the claim, so a caller who may no longer
run the import cannot use up the preview. `S8` proves it in the row (status, hash and expiry
unchanged) and by the same token applying once the grant returns. A run the engine refuses (a file
past the all-or-nothing bound) is an `ApplyRefused`, now an `AppError`: 400 with its message key
instead of 500 (F-250, `test/integration/import-apply.test.ts`).

## An apply that would make customers wait is refused, before the token is spent

All-or-nothing is one transaction, so every row it changes stays locked until its last row. For
places that reaches past the operator: an address save checks its place's row (the foreign key's
`FOR KEY SHARE`), and that waits on a place the apply has renamed or given a key (`sourceKey` and
the `(parentId, level, name)` unique are key columns), most often the provinces a migration binds by
ISO code. Reads never wait, and neither does a checkout's read. An importer that declares
`blockingApply` (places: 2,000 rows, measured 11.5 s, against about 7 minutes at 30,000) is refused
past it with 409, unless `acknowledgeBlocking=true`. The check reads the preview's row count and
runs before the claim, so the refused operator keeps the preview and applies it in best-effort mode,
which commits one row at a time, or acknowledges it in a quiet window.

## Perf

`notBenchable` — each request consumes a single-use nonce and writes production rows, so the second
request of a load test measures the refusal.
