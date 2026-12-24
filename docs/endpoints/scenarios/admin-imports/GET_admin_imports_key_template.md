---
id: GET /admin/imports/{key}/template
auth: admin
feature: "—"
test: test/endpoint/admin/imports.test.ts
dependsOn:
  - GET /admin/imports/
  - POST /admin/auth/login
settings: []
i18n: n/a
notes: "A template that parses is not a template that matches — the parser ignores an extra column by design, so the round trip needs the parser's own report as its instrument."
perf:
  notBenchable: "the response is generated per request from the importer definition and written through a temporary file; a load test measures the spreadsheet writer"
---

# GET /admin/imports/{key}/template — scenarios

- **Auth:** admin · **Permission:** the importer's own write permission
- **Test:** `test/endpoint/admin/imports.test.ts`

## 🔴 "The template parses" is not the assertion, and finding that out cost a sabotage

The obvious test downloads the template, uploads it back, and expects a 200. The first version of S1
did exactly that, and a generator emitting a spurious header column went **green**.

The reason is a design decision in the parser, and a correct one: _an extra column is ignored, and
reported_. An operator who added a notes column to their working copy should not have their file
refused. So a template with one column too many uploads, previews, and answers 200 — and a round trip
that only reads the status code cannot tell it from a correct one.

The instrument is the parser's own report, which the preview returns. `extraColumns` names every
header the importer did not recognise; `missingOptional` names every column of the importer the file
did not carry. **Both empty** is "no extra column, no missing one", measured across the two routes
rather than by comparing the generator with itself.

Measured: adding a column to `templateHeader` reddens S1; removing one reddens S1; neither is visible
to a status-code assertion.

`import-template.test.ts` → **"round-trips with no extra column and no missing one"** asserts the
array comparison and the parse; this asserts the report, which is the only one of the three that
fails in both directions. Credited by title rather than by path, so a grep finds the credit if the
test it names ever goes away.

## 🔴 404 for a withheld importer, and the reason is written on the route

`GET /admin/imports/` answers "which imports may I run" by **omission**. This route has to agree, or
the pair becomes an oracle: a list that hides an importer beside a route that says "403, and yes it
exists" tells an operator exactly what has been kept from them, one probe at a time.

This route gets it right. **The upload route next door does not** — it answers 403 for the same
condition, which is #1004. S3 asserts this route's 404 and the `POST` document records the
divergence, so the inconsistency is pinned from both sides.

## `format=json` is refused, and the absence is a decision

JSONL is the only importable JSON form: a JSON array has to be held whole to be parsed, which is the
memory ceiling the engine exists to remove. A JSON-array template would be the one file here it is
worth nobody's while to produce, so the format enum omits it and asking is a 400 rather than a
silently substituted CSV.

## Scenarios

| #   | Given / When                                                                                            | Then                                                                                                                                    | Class      |
| --- | ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | 🔴 The template is downloaded, uploaded back, and previewed                                             | 200 at every step, served as an attachment with `private, no-store`; and the preview reports **no** extra column and **no** missing one | round-trip |
| S2  | `?format=json`; `?format=pdf`                                                                           | 400 for both — JSONL is the only importable JSON form, and the enum says so                                                             | validation |
| S3  | 🔴 An importer this operator may not run, and one that does not exist                                   | 404 for both, byte-identical                                                                                                            | notfound   |
| S4  | No session; a signed-in customer                                                                        | 401; 403                                                                                                                                | unauth     |
| L1  | 🔴 The template asked for with `Accept-Language: fa` (in `test/endpoint/admin/transfer-labels.test.ts`) | The header row is the English labels: it is what the upload matches on, so it never follows the reader's language                       | locale     |

**Not applicable.** `happy` is S1's first half, which is the only success this route has.
`forbidden` — deliberately none: a withheld importer is S3's 404, and that is the whole point.
`conflict` — a read. `ownership` — the template is derived from a definition and belongs to nobody.
`feature-gate` — not behind a flag. `locale` — the header is the importer's column labels, which are
not translated; recorded rather than asserted, because asserting the current answer would pin an
accident. `list` — a single file. `pii` — the template carries an example row of invented values and
no data. `ratelimit` — not metered; the upload is.

## Perf

`notBenchable` — the response is generated per request from the definition and written through a
temporary file, so a load test measures the spreadsheet writer rather than the route.
