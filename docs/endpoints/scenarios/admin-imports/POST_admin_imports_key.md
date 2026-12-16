---
id: POST /admin/imports/{key}
auth: admin
feature: "—"
test: test/endpoint/admin/imports.test.ts
dependsOn:
  - GET /admin/imports/
  - POST /admin/auth/login
settings: []
i18n: n/a
notes: "The one route that takes a file from a human and writes production data — rate-limited per OPERATOR, because several people share an office address."
perf:
  notBenchable: "rate-limited to six per minute per operator; a load test measures the limiter, and each request must carry a distinct multipart body"
---

# POST /admin/imports/{key} — scenarios

- **Auth:** admin · **Permission:** the importer's own write permission
- **Test:** `test/endpoint/admin/imports.test.ts`

## Nothing is stored until the operator, the importer and the file have all been accepted

The order matters and it is the whole of the retention guarantee. The parameters are resolved before
the upload gate — answering "you did not name a content type" costs nothing and does not need a
twenty-megabyte body read first. The gate runs before the object and before the row. So a refusal has
written nothing anywhere, and the assertion is a **count of stored objects after the refusal**,
never a reading of the error message.

The stream aborts at the policy's ceiling rather than at a constant here, so an oversized upload is
never fully held in memory. A size check that runs after the body is buffered is a memory-exhaustion
vector wearing a validation's clothes.

## Rate-limited per OPERATOR, not per address

The app-wide limiter keys on the client IP, which is the right default and the wrong unit here.
Several operators in one office share an address, so an IP-keyed limit means one person uploading a
batch locks out their colleagues — and an attacker with a session does not need to share anybody's
address. Six per minute is generous for anybody working and hostile to anybody scripting.

## ✅ It answered 403 where the template answers 404 — #1004, FIXED in wave 4

`createImport` used to throw `ForbiddenError` for an importer the caller may not run. The template
route one door down throws `NotFoundError` for the same condition, and **its own comment stated the
rule this one broke**:

> a list that hides an importer beside a route that says "403, and yes it exists" tells an operator
> exactly what has been kept from them, one probe at a time.

One multipart request per key enumerated which importers exist beyond the caller's permission. S2
asserted the current behaviour **and** the template route's, so the pair was demonstrably inconsistent
rather than this being a reading of one route alone — and it went red the moment the decision was
taken, which is exactly what it was written for.

**Decided in wave 4: hide it here too.** `createImport` now throws the template route's own
`transfer.unknown_definition` 404. The rule generalises past this pair — a surface whose catalogue
endpoint filters by grants must refuse a withheld key exactly as it refuses an unknown one — and it
is enforced by `test/endpoint/_meta/catalogue-refusals.test.ts`, which derives the population from
the tree and fails when a new site arrives undeclared.

## Scenarios

| #   | Given / When                                                       | Then                                                                                                                                                   | Class      |
| --- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------- |
| S1  | A valid CSV for an importer the caller may run                     | 201; the row is an IMPORT for that key, requested by this operator, with the file stored and the target table still empty — the upload applies nothing | round-trip |
| S2  | An importer this operator may not run, and one that does not exist | **404 to both**, with the same body, agreeing with the template route (#1004, fixed); neither writes an object or a job row                            | notfound   |
| S3  | An unknown importer key                                            | 404                                                                                                                                                    | notfound   |
| S4  | A file breaching the `import_file` policy                          | Refused, and the object store is empty afterwards — asserted by counting, not by reading the error                                                     | validation |
| S5  | A seventh upload inside one minute                                 | 429                                                                                                                                                    | ratelimit  |
| S6  | Two operators uploading from one session each                      | The limit counts per operator, so one busy administrator does not lock out a colleague                                                                 | ratelimit  |
| S7  | No session; a signed-in customer                                   | 401; 403, and nothing stored                                                                                                                           | unauth     |

**Not applicable.** `conflict` — two uploads of one file are two jobs, which is correct: an operator
may legitimately re-run a file, and the idempotence lives in the importer's match rule rather than
here. `ownership` — a create has no prior owner; the jobs it makes carry that class on the preview,
apply and ledger routes. `feature-gate` — not behind a flag. `locale` — the response is a job.
`list` — a create. `pii` — the response is the job row, which carries the file's name and no content.

## Perf

`notBenchable` — six per minute per operator, and each request needs a distinct multipart body. A
load test measures the limiter and the body builder.
