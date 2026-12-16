# T30.111 — The import surface: what a file will do, and what it did

Closes #768.

Six endpoints, eleven acceptance criteria. The scenario class is AFTER THE FACT: every other import
surface is asked before or during, and this one is asked when something already looks wrong. Its
failures are quiet by nature — a ledger that over-reports makes a clean import look destructive, and
one that under-reports makes a destructive one look clean.

## The gap was one endpoint and two controller decisions

The engine is covered thoroughly. `import-apply`, `import-preview`, `import-ledger`,
`import-template`, `import-hostile-files` and four per-entity suites drive all-or-nothing,
best-effort, scope refusals, resumption, the rollback, and the ledger's own rules. None of it is
repeated here.

What none of them reached was **`POST /admin/imports/jobs/{id}/apply`**. Grep the suite for that URL
and it does not appear: every apply test calls `applyImport` at the service with a hand-parsed file.
That matters because two of this bundle's criteria are decisions the **controller** makes and the
service does not — spending the nonce (AC9) and choosing the default mode (AC10). Both were
implemented and neither was asked of anything.

`test/endpoint/admin/imports.test.ts` also named no endpoint. Its describes were titled by class and
by AC, so `conventions.test.ts` read none out of it.

## The findings

### 🔴 #1003 — two simultaneous applies with one token both succeed

The nonce is spent **after** the apply, in a separate update, with no claim taken on the job first.
Two requests carrying one token both read a job whose `previewTokenHash` is still set, both pass
`checkPreview`, and both apply the file. Measured against `main`, through these routes:

```
a = 200 {"counts":{"created":1,"updated":0,"skipped":0,"failed":0}}
b = 200 {"counts":{"created":0,"updated":0,"skipped":1,"failed":0}}
```

The second re-executed the whole file against data the preview no longer described, which is the
exact sentence the controller gives as its reason for spending the nonce. It reported a skip only
because the redirect importer's match rule found the row the first run had just created — a property
of each importer, not of this endpoint. An importer whose match columns cannot identify a row it just
wrote applies the file twice for real.

Reachable: the route's own limit is twelve per minute per operator, so it is built to accept a retry.

The codebase already has the fix one directory over. The export runner takes a **claim**, not an
update, with the comment "two runners building one export would both write an object and one would
orphan the other's". The same shape applies and is not used.

The scenario is written and `skip`ped with the issue linked, so it turns green when the spend becomes
a conditional write taken before the apply.

### 🔴 #1004 — the upload answers 403 where the template answers 404

`GET /admin/imports/{key}/template` answers 404 for an importer the caller may not run, and its own
comment states why:

> a list that hides an importer beside a route that says "403, and yes it exists" tells an operator
> exactly what has been kept from them, one probe at a time.

`POST /admin/imports/{key}` answers **403** for the same condition. The pair the comment describes as
an oracle exists, on the route next to it. One multipart request per key enumerates which importers
exist beyond the caller's permission.

Recorded as-behaves with both routes asserted in one test, so the inconsistency is pinned rather than
the defect hidden. It fails when #1004 is fixed, which is when the assertion should be flipped.

### AC4 asks for keyset pagination; the code deliberately does offset

Not a defect, and not silently dropped either. The criterion asks for a keyset cursor, an opaque
value and no `total`. `src/models/import/import.schemas.ts:32-43` records the opposite decision **and
its reasoning**: a keyset cursor was the first draft and was withdrawn because no other endpoint in
this API speaks that dialect, so it would have been a second pagination contract — one clients must
learn, and one the #531 list contract and its meta-test do not describe.

The code is the later decision and the criterion was not amended. Asserting the criterion would fail
against a choice somebody made on purpose; asserting nothing would leave the divergence to be
rediscovered by whoever reads the AC next. So the contract this endpoint actually has is pinned —
offset pages, a `total`, and a `pageSize` bound that refuses rather than clamps — and the criterion is
answered on the issue for the owner to amend or reverse.

## 🔴 "The template parses" is not the assertion, and a sabotage is what said so

The obvious template test downloads it, uploads it back, and expects a 200. The first version of this
one did exactly that, and a generator emitting a spurious header column went **green**.

The reason is a correct design decision in the parser: _an extra column is ignored, and reported_. An
operator who added a notes column should not have their file refused. So a template with one column
too many uploads, previews and answers 200, and a round trip reading only the status cannot tell it
from a correct one.

The instrument is the parser's own report, which the preview returns: `extraColumns` names every
header the importer did not recognise, `missingOptional` names every column of the importer the file
did not carry. Both empty is "no extra column, no missing one", measured across the two routes.
Adding a column to the generator reddens it; removing one reddens it; neither is visible to the
status code.

That is what AC11 means by "a template an importer PARSES rather than two header arrays agreeing".
Two header arrays agreeing proves the generator agrees with itself.

## The paired-guard shape, for the third time in this lane

The importer catalogue maps a definition to a catalogue item by hand, omitting `match.find` and
`apply`, which are functions and would serialise as source text naming internals. Measured:

| Sabotage                                                      | Reddens                  |
| ------------------------------------------------------------- | ------------------------ |
| the registry spreads the definition's functions into the item | nothing                  |
| `importerSchema` admits `find` and `apply`                    | nothing                  |
| both together                                                 | the leak scenario, alone |

The export status read (T30.110) and the saved-preset row (T30.155) are the other two. Three
instances is enough to state the rule: **a sabotage that leaves a wire assertion green has not shown
the assertion is blind.** It may have shown the other layer is holding, which is what defence in
depth is for. The cost that follows is the real one — a refactor removing either layer sees nothing
fail, and the second removal leaks.

## Sabotage log

Each row is a full run of the file, each restored with `git checkout -- <path>`.

| Sabotage                                                               | Reddened                                          |
| ---------------------------------------------------------------------- | ------------------------------------------------- |
| The apply stops spending the nonce                                     | the single-use scenario, alone                    |
| The apply defaults to best-effort                                      | the default-mode scenario **and** its consequence |
| The preview token is stored reversibly, and the whole flow still works | the hash scenario, alone                          |
| The template grows a column its importer does not have                 | the template round trip, alone                    |
| The template drops a column its importer declares                      | the template round trip, alone                    |
| The template route confirms a withheld importer with a 403             | both refusal-comparison scenarios                 |
| The registry spreads the definition's functions                        | nothing (the response schema strips them)         |
| The response schema admits them                                        | nothing (the registry produces none)              |
| Both together                                                          | the catalogue leak scenario, alone                |
| The ledger records skipped rows too                                    | the re-upload scenario, alone                     |
| The ledger marks every row CREATE                                      | the create-versus-update scenario, alone          |
| A job stops being the requester's own                                  | all three ownership comparisons                   |

## Acceptance criteria

| AC                                                                      | Where                                                                                                                                                    |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 — a skipped row is absent from the ledger                             | `imports.test.ts` — a re-upload of an unmodified file, with the first job's full ledger beside the second's empty one                                    |
| 2 — create and update distinguished                                     | `imports.test.ts`                                                                                                                                        |
| 3 — somebody else's job is a 404 on the JOB                             | `imports.test.ts`, compared byte for byte against an id that never existed, on the preview, the apply and the ledger                                     |
| 4 — keyset pagination, opaque cursor, no total                          | **Diverges.** The code is offset with a `total`, deliberately and with the reasoning recorded. Pinned as-behaves; the criterion is answered on the issue |
| 5 — the ledger outlives the row errors beside it                        | `import-ledger.test.ts` → **"is classified retained, unlike the row errors beside it"**                                                                  |
| 6 — the upload is bounded before parsing and a rejection writes nothing | `imports.test.ts`, by counting stored objects after each refusal                                                                                         |
| 7 — a decompression bomb is refused without expansion                   | `import-hostile-files.test.ts` → **"refuses on the RATIO, proven by changing only the ratio"**                                                           |
| 8 — the upload is rate-limited per operator                             | `imports.test.ts`, including that one operator does not lock out a colleague                                                                             |
| 9 — a preview token confirms exactly ONE apply                          | `imports.test.ts` sequentially; **skipped** for the concurrent case with #1003 linked                                                                    |
| 10 — omitting `mode` gives all-or-nothing                               | `imports.test.ts`, both the field and its consequence                                                                                                    |
| 11 — a template its importer parses, and a 404 for one it may not run   | `imports.test.ts`, via the parser's report; the 404 asserted on the template route and its absence on the upload recorded as #1004                       |

## Credits are by TEST TITLE, not by file

Two of the eleven criteria are proved in files this lane does not own, and both are named above by
the **title of the test** rather than by the path.

A credit that names a file is correct when it is written and cannot be falsified later: somebody
weakens or deletes that test and the criterion silently loses its proof, with nothing red anywhere. A
title is greppable, so an orphaned credit is one search away. The scenario documents do the same
wherever they lean on the integration suites.

## Files

- `test/endpoint/admin/imports.test.ts` — 28 tests added, 37 in the file (1 skipped)
- `docs/endpoints/scenarios/admin-imports/` — six scenario documents, 37 scenarios

Nothing under `src/` changed.

## The fast check

```
npm run typecheck                          4 tsconfigs, exit 0
npx vitest run test/endpoint/admin         101 files · 2576 passed | 104 skipped (2680)
npx vitest run test/endpoint/_meta/         21 files · 146 passed (146)
```

`perf: pending` on three. `notBenchable` on the template (generated per request through a temporary
file), the upload (six per minute per operator, and each request needs a distinct multipart body) and
the apply (each request consumes a single-use nonce, so the second request of a load test measures
the refusal). The gate and the benchmarks belong to the coordinator.
