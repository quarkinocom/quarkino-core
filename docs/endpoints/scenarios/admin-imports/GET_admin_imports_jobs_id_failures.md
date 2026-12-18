---
id: GET /admin/imports/jobs/{id}/failures
auth: admin
feature: "—"
test: test/endpoint/admin/imports.test.ts
dependsOn:
  - POST /admin/imports/jobs/{id}/apply
  - POST /admin/auth/login
settings: []
i18n: per-locale
perf:
  notBenchable: "the cost is one job's stored rows written to a temporary file and read back; a load test would measure the file system"
notes: "The rows were stored at the end of every run and read back by a loader nobody called; an operator told eleven rows failed had no way to see which."
---

# GET /admin/imports/jobs/{id}/failures — scenarios

- **Auth:** admin · **Permission:** the job being the caller's own, and the importer's own permission asked again
- **Test:** `test/endpoint/admin/imports.test.ts`

## The report is the operator's own file with one column added (F-252)

An apply stores each refused row beside the header it was uploaded under. This route returns them as
a file: the operator's header, then the failed rows only, then a last column saying why. Correcting
those rows and uploading the file again imports what was refused, which is the whole point, so the
header is the upload's and not the importer's, and the reason column is named so the importer never
reads it as data. A spreadsheet upload comes back as XLSX and anything else as CSV. The reason is
rendered at read time in the caller's language: the stored value is a message key and the offending
cell.

## Refusals that look alike on purpose

Another operator's job and an id that never existed answer the same 404, byte for byte. An owner whose
right to run the importer was revoked answers `transfer.unknown_definition`, the 404 the upload gives,
and the response carries none of the file's rows. A job with no stored failures is a 404
`transfer.import.report.none` rather than an empty file: there is nothing to correct, and an empty
download would read as a report that found nothing wrong.

## Scenarios

| #   | Given / When                                                             | Then                                                                                                                                                                                                                                     | Class      |
| --- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | 🔴 A two-row file with one refused row is applied; the failures are read | 200 `text/csv`, an attachment named `<importer>-failures.csv`, `no-store`; the header is the upload's plus the reason column; one data line, the refused row; the good row is absent; the stored rows and the target table are unchanged | happy      |
| S2  | 🔴 An XLSX job whose upload was already purged                           | 200 with the spreadsheet content type and an `.xlsx` name; the bytes are a workbook, built from the stored header and rows alone                                                                                                         | happy      |
| S3  | `Accept-Language: fa`                                                    | The reason column header is the Persian catalogue string and not the English one                                                                                                                                                         | locale     |
| S4  | 🔴 A job with no failed rows                                             | 404 `transfer.import.report.none`                                                                                                                                                                                                        | notfound   |
| S5  | 🔴 Another operator's job, and an id that never existed                  | 404 for both, byte-identical; the owner still gets 200                                                                                                                                                                                   | ownership  |
| S6  | 🔴 The owner's grant revoked after the apply (F-075)                     | 404 `transfer.unknown_definition`, no row of the file in the body; 200 once the right is back                                                                                                                                            | forbidden  |
| S7  | A querystring parameter the route does not declare                       | Ignored: the same status and the same body                                                                                                                                                                                               | validation |
| S8  | No session; a signed-in customer                                         | 401; 403                                                                                                                                                                                                                                 | unauth     |

**Not applicable.** `round-trip` — a read; it reads back what the apply stored. `conflict` — no
write. `feature-gate` — not behind a flag. `list` — a file, not a page: past the stored bound of
1,000 rows the report's first line says it is incomplete (`import-failure-report.test.ts`). `pii` —
every cell but the last is the operator's own upload; the reason is built from a key and a value they
supplied. `ratelimit` — not metered.

## Perf

`notBenchable` — the cost is the stored rows of one job, written to a temporary file and read back;
a load test would measure the file system.
