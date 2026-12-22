---
id: POST /admin/i18n/glossary/import
auth: admin
feature: "—"
test: test/endpoint/admin/glossary.test.ts
dependsOn:
  - POST /admin/i18n/glossary/
settings: []
i18n: n/a
notes: "🔴 Five hundred rows are ONE change: one revision advance for the whole import, because the memory's invalidation cost is per change somebody made, not per row a file contained."
---

# POST /admin/i18n/glossary/import — scenarios

- **Auth:** admin (`content.*.edit` ← `content:manage`)
- **Test:** `test/endpoint/admin/glossary.test.ts`

## One revision for five hundred rows

This is the endpoint AC 1 is really about. An import of 500 terms is **one thing somebody did**, and
the revision advances once. Bumping per row would be arithmetically harmless — the memory only
compares "older than current" — but it would make the counter a row counter rather than a change
counter, and the first person to read it as "how many times has this vocabulary changed" would be
wrong by two orders of magnitude.

It is also one transaction: every upsert plus the bump, so a file that fails halfway leaves the
glossary and the counter exactly as they were, rather than a half-imported vocabulary with a revision
that says something changed.

## The rows are the file's parsed content, and the API takes rows

The admin panel reads the file; the API takes `rows`. So the contract is one shape whatever the file
was, and this endpoint has no multipart, no encoding guesswork and no filename. What it does have is a
bound: `maxItems: 500`, mirrored by `MAX_IMPORT_ROWS` in the service.

**The schema answers first.** 501 rows are `REQUEST_VALIDATION` naming `rows`, and the service's
`glossary.import_too_large` is unreachable through HTTP. The scenario asserts the _code_, not just the
400, because the two bounds are indistinguishable by status alone and only one of them is actually
load-bearing here.

## Last row wins, and it is a decision

Within one file a term may appear twice — a hand-edited spreadsheet, two people's sections merged.
`byTerm` is a `Map` filled in order, so the **last** row for a term wins, deterministically. The
alternative is not "the first row wins", it is "whichever row the database happened to apply second",
which is a coin toss that changes between runs. AC 5 asks for this explicitly, and nothing asserted it
before.

The counts follow from the same map: `created` and `updated` count **distinct terms**, not rows. Six
rows carrying four distinct terms report four, which is the honest number for a file that repeated
itself.

## Upsert, so an import is safe to repeat — and an identical file costs nothing

A term that already exists has its targets **replaced**, not merged: the file is the statement of
record. The service reads the stored `targets` of every term in the file first, and when **no** term is
new and **none** differs from what is stored (`sameTargets`) it returns `{ created: 0, updated: 0 }`
before opening the transaction: no row is written, the revision does not move, and no audit row is
recorded. Re-uploading a file unchanged is what an operator does after a failed import or a browser
refresh, and it must not cost them the translation memory; a nightly sync of an unchanged file is free
for the same reason (S11).

The comparison is per file, not per row: one new or changed term makes the whole file a change, the
transaction applies every row, and the revision advances once. A changed file counts every distinct
term as `updated` or `created`, including the terms in it that did not change.

## Scenarios

| #   | Given / When                                                                 | Then                                                                                                             | Class      |
| --- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | Two new rows, one with a fixed target                                        | 200 `{ created: 2, updated: 0 }`; both read back through the list with their targets                             | happy      |
| S2  | One new row beside one existing term                                         | 200 `{ created: 1, updated: 1 }`, and the existing term's targets are **replaced**, not merged                   | happy      |
| S3  | Exactly 500 rows                                                             | 200 `{ created: 500 }` and the revision advanced by **exactly 1** — the bound is inclusive, and it is one change | round-trip |
| S4  | Six rows carrying four distinct terms, one term twice with different targets | 200 counting four, and the stored targets are the **last** row's — deterministic, not a coin toss (AC 5)         | edge       |
| S5  | 501 rows                                                                     | 400 `REQUEST_VALIDATION` naming `rows` — the schema's bound speaks, not the service's message                    | validation |
| S6  | `{ rows: [] }`; `{ rows: [{}] }`; an unknown top-level key                   | 400 each, `details.fields` naming the offending path                                                             | validation |
| S7  | A row whose term is only whitespace                                          | 400 `BAD_REQUEST` from `validTerm`, and **nothing was imported** — the whole file is refused, not its good rows  | validation |
| S8  | An import into another organisation's context                                | Only that organisation's glossary changes, and the first organisation's revision does not move                   | ownership  |
| S9  | No cookie; a garbage token; a signed-in customer                             | 401, 401, 403                                                                                                    | unauth     |
| S10 | An admin whose role does not hold `content:manage`                           | 403, and no rows written                                                                                         | forbidden  |
| S11 | The same file imported twice                                                 | 200 `{ created: 0, updated: 0 }` the second time, revision unmoved; one changed term makes it a change again     | edge       |

**Not applicable.** `notfound` — an import addresses nothing by id. `conflict` — the upsert is the
answer to a duplicate, by contract, so there is no 409 to have. `list`, `locale` — the response is two
integers. `pii` — likewise. `feature-gate`, `ratelimit` — none declared, and worth stating for an
endpoint that accepts 500 rows at a time: the bound is the protection, not a limiter.
