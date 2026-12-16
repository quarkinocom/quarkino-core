# T30.202 — A visitor's saved searches

Endpoint QA for the four `/me/saved-searches/*` routes. Four scenario documents, one endpoint test
file, 39 scenarios of which 2 are skipped against a filed defect. No file under `src/` is changed by
this branch.

Closes #800.

## What the bundle found

🔴 **#933 — a saved search cannot hold a filter.** Every field predicate is refused at save _and_, on
a row that already holds one, at every run: `400 Unknown filter field: <key>`, for a field the
content type declares and that the public list filters on happily. `fields` is the only filter the
`content_list` surface offers, so in practice the only saved search that can exist is one whose
filters are `{}` — "everything of this type". The feature stores questions it will not answer.

The cause is a module-level seam. `compileFilterTree` checks predicate keys against an allow-list set
by `withAllowedFilterFields()` and restored in a `finally`; `listPublishedEntries` sets it from the
content type's declared fields, and the saved-search service — at
`saved-search.service.ts:81` and `:151` — calls `compileFilters` outside it. The allow-list is
therefore the empty set every time.

**A second defect sits behind it, and that one fails open.** The controller forwards the stored
filter only when it is a string:

```ts
filter: typeof filters.fields === "string" ? filters.fields : undefined,
```

`listPublishedEntries` takes a string, so a structured tree — the form the body schema documents and
this bundle's AC5 requires — is replaced by `undefined`: the clause is **dropped** and the run
returns the unfiltered set. That is the one failure mode a saved search must not have. Whoever
repairs the allow-list has to repair both, or the first fix turns a refusal into a silent widening.
It cannot be reproduced end-to-end today, because the first defect refuses the row before it can be
stored; it is recorded on the issue and in the run endpoint's scenario document rather than as a
failing test.

Severity high, not critical: it fails closed. A saved search with empty filters returns exactly what
the ordinary public list would.

## 🔴 How nine passing tests sat on top of it

`test/integration/saved-searches.test.ts` is a good suite. It moves the world between the save and
the run, which is the only way the re-authorisation claim gets examined at all. And **every scenario
in it saves `filters: {}`.**

That is the shape worth carrying out of this bundle: a suite can be thorough about the mechanism
around a value and never once supply the value. The mechanism was tested from every side —
ownership, the ceiling, the upsert, the retired filter, the unpublish-between — and the payload was
always the empty object, so the one thing that makes it a _search_ was never exercised.

The audit rule was followed the other way too: what the existing suite already proves is
**referenced** from each scenario document rather than rewritten, with the block named. Two tests of
one rule disagree the day the rule changes.

## What the endpoint tests add

| Endpoint                          | Scenarios | Added over the existing suite                                                                                                                                            |
| --------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /me/saved-searches/`         | 6         | the envelope, the exact key set, the owner's absence over the raw body, 401 on a garbage token, the ceiling in one response                                              |
| `POST /me/saved-searches/`        | 15        | `details.fields` on every malformed shape, the whitespace-only name, the trim as identity, the undeclared property, the unknown `typeKey`, two accounts keeping one name |
| `DELETE /me/saved-searches/{id}`  | 5         | the round-trip to the row, the second delete, the 401s, and code-and-message equality with the never-existed 404                                                         |
| `GET /me/saved-searches/{id}/run` | 13        | the paging bounds, the closed querystring, something _arriving_ after the save, the retired content type, and the widening comparison in S9                              |

Two of the 39 are `it.skip` with #933 linked — the ones that assert a stored predicate is kept (POST
S15) and that it narrows (run S13). They are written out rather than deferred: they are what the
endpoint is for, and they should be the first thing that goes green when the issue is fixed.

## Three decisions recorded because the opposite reading is equally plausible

- **A 404 for a stranger's id is asserted by code and message, not by status.** A 404 that differed
  in either from the never-existed case would still be an enumeration oracle. Asserting the status
  alone is how this lane's T30.26 shipped three green scenarios that were wrong about which rule had
  refused.
- **The owner-absence assertion here is holding a schema, not a mapper.** `listSavedSearches`
  returns the Prisma rows whole, `userId` included; `savedSearchListSchema` declaring six properties
  is what strips it. Sabotage 5 below is therefore a _schema_ sabotage, and it reddens three
  scenarios at once. On a response declaring `additionalProperties: true` the identical assertion
  would be testing the mapper instead, and nothing in the test would say which one you had written.
- **The run's querystring is closed on purpose.** A filter parameter there would be a way to amend a
  stored question at the moment it runs, which is what "re-authorised at execution" must not become.
  A closed schema reads as an omission unless a scenario asserts it, so S5 does.

## Every 🔴 scenario was proved able to fail

Nine sabotages, each applied at an anchor asserted unique, each restored with
`git checkout -- <path>` and the tree verified clean after every one.

| #   | What was broken                                                  | What went red                                                                        |
| --- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| 1   | `deleteSavedSearch` drops `userId` from its `where`              | DELETE S4 — a stranger's delete succeeds                                             |
| 2   | `getSavedSearch` drops `userId` from its `where`                 | run S11 — a stranger runs another visitor's search                                   |
| 3   | the run stops re-validating the stored filters                   | run S9 **and** S10 — the stale filter is dropped and the answer widens to everything |
| 4   | `listSavedSearches` is no longer scoped to the caller            | list S4 — another account's search in the body                                       |
| 5   | `savedSearchProperties` declares `userId`                        | list S1, list S5 **and** POST S14 — the schema is the guard                          |
| 6   | the ceiling counts an edit as a new search (`!existing` removed) | POST S11 — repairing a search at the limit is refused                                |
| 7   | the name is stored as typed rather than trimmed                  | POST S4 and S5 — padded duplicates, and a name of three spaces is accepted           |
| 8   | the run keeps a per-id cached result set                         | run S2, S6 **and** S7 — both directions of the TIME class                            |
| 9   | a stranger's search is a 403 instead of a 404                    | run S11 — the oracle                                                                 |

Sabotage 8 is the one worth keeping. There is no cache in this code to break, so the sabotage
_adds_ one — which is the defect the AC forbids, written as somebody optimising would write it. It
reddens S6 and S7 together, and S7 is the half that matters: a cache rebuilt on every read is
indistinguishable from no cache as long as things only ever disappear.

Not sabotaged, and recorded rather than claimed: the run passes `admin: false`, and flipping it to
`true` changes no test, because every filter in the registry is `public: true` today. The existing
integration suite guards that structurally and says why; duplicating it here would have added a
second copy of one rule.

## Fast check

| Command                                | Result                         |
| -------------------------------------- | ------------------------------ |
| `npm run typecheck`                    | clean, all four tsconfigs      |
| `npx vitest run test/endpoint/account` | 8 files, 168 passed, 2 skipped |
| `npx vitest run test/endpoint/_meta/`  | 21 files, 146 passed           |

`npm run gen:inventory` was run to validate the front-matter and reverted: the four rows come back
complete (6 · 15 · 5 · 13 scenarios, all four ticks) and the generated files are the coordinator's.

No benchmark (rule 7). `DELETE` carries a `notBenchable` reason — after the first request every
other one measures the 404 — and the other three are benchable and omit `perf` entirely.

## Issues filed, scenarios skipped

**#933** (high · `type::bug` · `area::content` · `area::search`) — the defect above, both halves. Not
fixed in this branch: the repair touches the shared filter-compilation path, which rule 4 puts
outside a QA bundle. Two scenarios are `skip`ped with it linked, and both name it in their comment.
