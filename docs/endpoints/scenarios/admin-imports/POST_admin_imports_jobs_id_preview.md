---
id: POST /admin/imports/jobs/{id}/preview
auth: admin
feature: "—"
test: test/endpoint/admin/imports.test.ts
dependsOn:
  - POST /admin/imports/{key}
  - POST /admin/auth/login
settings: []
i18n: n/a
notes: "Runs the whole decision inside a transaction that is always rolled back — so a preview cannot write even if a definition's own code would."
---

# POST /admin/imports/jobs/{id}/preview — scenarios

- **Auth:** admin · **Permission:** none beyond the job being the caller's own
- **Test:** `test/endpoint/admin/imports.test.ts`

## What it is for

An import is the one back-office action that changes production data in bulk from a file a human
assembled. The preview is where an operator finds out what the file would do while it is still free
to find out — the counts, a bounded sample of each category, and the errors, with nothing written.

The rollback is unconditional rather than conditional on the definition behaving: the whole decision
runs inside a transaction that is always rolled back, so a definition whose own code writes cannot
make a preview write. `import-preview.test.ts` → **"leaves every table in the database byte-for-byte
unwritten"** and **"undoes a definition that DOES write, rather than trusting it not to"** prove
that against a whole-database snapshot of row counts **and** `sum(xmin)`, because a row count cannot
see an upsert that updated an existing row — an assertion that has passed against code that
demonstrably wrote, twice in this project. Credited by title rather than by path, so the credit is
greppable if either test goes away.

S1 asserts the same property through the **route**, on the target table, which is the layer the
snapshot does not exercise: the redirect table is empty after a preview of a file that would create
two.

## 🔴 The nonce is hashed, and "different from the token" is the weak form

S1 asserts `previewTokenHash` **is** the SHA-256 of the token that was returned. A reversible
encoding — base64 of the token, applied on both sides so the whole flow still works — satisfies
`!==` and defeats nothing: whoever reads the row can still confirm the import. Measured: replacing
the digest with base64 on both sides reddens S1 alone, and reddens nothing under the weaker
assertion.

The response is also checked not to echo the stored hash, which is the other half of the same idea.

## 🔴 Somebody else's job is compared, not merely refused

An empty page or a distinct message for another operator's job would tell the caller the id was real,
which is all that is needed to walk somebody's import history. So S2 compares the body against an id
that never existed, byte for byte.

## A preview is itself a write, and the round trip is on the JOB

The preview writes nothing to the **target** table, which is its whole point. It does write to the
job: `status` becomes `PREVIEWED`, the nonce's hash and expiry are stored, and the summary the
operator was shown is kept — so a later reader can see what the decision was made against rather than
recomputing it against data that has since moved.

Those are two different statements and both need asserting. S1 is the first; S2 reads the job back
and is the round trip.

## Re-previewing is not a conflict

A second preview re-mints the token and re-describes the file against the data as it is **now**,
which is correct: a preview taken an hour ago describes a world that may have changed, and the
operator asking again is asking the right question. The previous token stops working, which is the
same guarantee stated from the other side.

## Scenarios

| #   | Given / When                                                                                                                               | Then                                                                                                                                                                                        | Class              |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | 🔴 A two-row file is previewed by its uploader                                                                                             | 200 with `counts.create` of 2, a token and an expiry; the target table is still empty                                                                                                       | happy              |
| S2  | 🔴 The job read back after that preview                                                                                                    | `status` is `PREVIEWED`; the stored value is the SHA-256 of the token that was returned; the response never echoes it                                                                       | round-trip         |
| S3  | A file with one good row and one the validator refuses                                                                                     | `counts.error` of 1 beside `counts.create` of 1, with a sample of each — the operator sees both before deciding                                                                             | happy              |
| S4  | 🔴 The same job previewed twice                                                                                                            | 200 both times, a different token each time, and the first token no longer confirms an apply                                                                                                | conflict           |
| S5  | 🔴 Another operator's job, and an id that never existed                                                                                    | 404 for both, byte-identical                                                                                                                                                                | ownership          |
| S6  | No session; a signed-in customer                                                                                                           | 401; 403                                                                                                                                                                                    | unauth             |
| S7  | 🔴 A stock-movement file whose rows the ledger refuses: a cost on stock going out, a reason filed under another kind (#758)                | 200; each row is an `error` sample carrying the LEDGER's key (`inventory.cost_not_on_outbound`, …) on the column to fix, never `row.service_failed`                                         | validation         |
| S8  | 🔒 A stock-movement file carrying a cost column, previewed by an operator without `inventory_cost.view` (#758)                             | refused as a file (`transfer.import.file.column_forbidden`), never read as an extra column and ignored                                                                                      | forbidden          |
| S9  | 🔴 A stock-movement file naming serials: a receipt of a new piece, an adjustment of one, a sale of a piece the unit never received (#1128) | the receipt is a `create`; the others are `error` samples under `serial_no_transition` and `serial_unknown`; no piece is created or moved                                                   | validation         |
| S10 | 🔴 An operator whose grant was revoked after the upload previews the job (F-075)                                                           | 404 `transfer.unknown_definition`; the job is still `QUEUED` with no token; the same job previews 200 once the right is back                                                                | forbidden          |
| S11 | 🔴 A job that is `RUNNING`, `READY` or `FAILED` is previewed (F-079)                                                                       | 409 `transfer.import.preview.not_previewable`; the row keeps its status and has no token hash or expiry                                                                                     | conflict           |
| S12 | 🔴 A job that was applied is previewed again (F-079)                                                                                       | 409; the status stays `READY`, no token is minted, and the file did not run a second time                                                                                                   | conflict           |
| S13 | 🔴 A file the importer cannot read (F-250)                                                                                                 | 400 `BAD_REQUEST` carrying `transfer.import.file.missing_columns`, not a 500; nothing written                                                                                               | validation         |
| S14 | `?background=true` (`test/integration/import-divisions.test.ts`, "runs in the worker")                                                     | 202 `{ status: RUNNING, previewToken }`; the token applies nothing (400) until the worker records the preview; then the job is PREVIEWED, `importPreview` holds the summary, `progress` 100 | happy · round-trip |

**Not applicable.** `validation` — the only input is the path parameter; there is no body and no
querystring schema. `forbidden` — a job that is not yours is S5's 404. `notfound` is folded into S5
for the same reason. `feature-gate` — not behind a flag. `locale` — the errors travel as message
keys the client localizes. `list` — the samples are bounded by the summary rather than paged.
`pii` — the sample rows are the operator's own uploaded file. `ratelimit` — not metered; the upload
and the apply are.

## The preview asks again, and only starts a job that has not started (F-075, F-079, F-250)

The importer's permission was asked once, at the upload. A job outlives a grant, so the preview
asks again: a caller whose right was revoked meanwhile gets the 404 the upload gives (`S10`), and the
job is left exactly as it was. The state is asked twice: the controller refuses a job that is not
`QUEUED` or `PREVIEWED` before reading the file (`S11`, `S12`), and `recordPreview` puts the state in
the `WHERE` of its write, so a preview racing an apply cannot mint a token for a second apply to run
beside the first (`test/integration/import-preview.test.ts`). A file that cannot be read (an empty
one, a missing column) is now an `AppError` and answers 400 with its message key (`S13`); it was a
plain `Error` and a 500. The preview's transaction shares the apply's 120 s bound (F-251); no test
reads it, because proving it means running a preview past Prisma's five-second default.

## Perf

`pending`. Benchmarking is serial and belongs to the coordinator.
