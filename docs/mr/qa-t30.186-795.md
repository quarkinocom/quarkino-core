# T30.186 — The place tree

Endpoint QA for the nine `/admin/divisions` routes. Nine scenario documents, 27 scenarios added to the
existing suite (51 in the file now), no file under `src/` changed.

Closes #795.

## This bundle's acceptance criteria were already met, and that is the finding

`test/endpoint/admin/divisions.test.ts` has been here since M54 T54.4 and it covers every criterion on
the issue — the derived pair refused in a body, the three growth shapes, the subtree move in one
transaction, the three refusals told apart by message, both directions of the grant, the per-locale
search with its ancestor paths, the delete refusal and the sibling reorder. Unusually completely.

🔴 **And the registry could not see any of it**, for the same reason it could not see the link-check
suite in !196: `_meta/conventions.test.ts` reads a file's endpoints out of its `describe` titles, splits
on an em dash, and continues past a file whose titles do not parse. `administering the place tree (M54
T54.4)` is real text with a real em dash and no endpoint, so a 576-line suite over nine endpoints
claimed none of them and all nine showed as untested in the inventory.

So the deliverable here is the nine scenario documents — which did not exist — plus the endpoint
contract the inherited suite had no reason to state, plus the titles that make the whole file legible.
Each document's table lists the endpoint's **whole** scenario set and says which rows the inherited
blocks prove, so nobody writes a second test of a rule that will change.

## 🔴 Two readings of the data model that the tests had to correct

**A node's own id is not in its own path.** `path` holds the ancestors, so its last segment is the
parent's id and a **root's path is `/`**, not `/{id}/`. I asserted it the other way round and the test
said so. That reading matters beyond a fixture: it is the one under which an off-by-one in the subtree
rewrite looks correct on the moved node and wrong only on its child, which is why the move scenario
reads both.

**A sibling set with equal `sortOrder` falls to the NAME**, not to insertion order. My first ordering
expectation put the earliest-created row first and was wrong. The fixture deliberately declares `Zeta`
before `Alpha` so that no insertion order can produce the answer — the same fixture discipline the
field-set bundle needed, applied before the sabotage rather than after it.

## The uniqueness claim was checked rather than trusted

The issue's premise is that this surface is the only way the gazetteer ever gains a city. A premise
about a write surface is not settled by reading the route list, so I swept the table's writers: every
write goes through `src/repositories/geo/division.repository.ts`, and it has exactly two callers — this
admin service and `prisma/seed/divisions.ts`.

The seed's own writer is **typed to three levels** (`"CONTINENT" | "COUNTRY" | "PROVINCE"`), which is
what makes the claim true. A new scenario asserts that structurally, with comments stripped first
because that file argues about the levels in prose. If somebody widens the union, the premise becomes
false with nothing else changing, and that is the assertion that says so.

## What the scenarios add

| Endpoint                                          | New | Inherited | Covers                                                                                                                                                     |
| ------------------------------------------------- | --- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/divisions/`                           | 4   | 4         | paging bounds, the bad sort naming its alternatives, the closed querystring, the `level`/`countryCode` filters, the name tiebreak                          |
| `GET /admin/divisions/search`                     | 4   | 2         | `q` required and bounded, the empty result, paging, the `level` narrowing                                                                                  |
| `POST /admin/divisions/`                          | 3   | 6         | `details.fields`, the coordinate bounds, the round-trip into `path`/`depth`, the uniqueness assertion                                                      |
| `GET /admin/divisions/{id}`                       | 2   | 3         | the id length bound, the exact fourteen-field shape                                                                                                        |
| `PATCH /admin/divisions/{id}`                     | 3   | 3         | the 404, the four fields that are not update fields, the position left alone                                                                               |
| `PATCH /admin/divisions/{id}/move`                | 3   | 3         | `parentId` required including `null`, the 404s, the root case on node **and** child                                                                        |
| `DELETE /admin/divisions/{id}`                    | 3   | 2         | the 404s, the id bound, the second delete, the guards                                                                                                      |
| `PUT /admin/divisions/{id}/translations/{locale}` | 5   | 1         | its first coverage as an endpoint: the store round-trip, idempotence by locale, the 422 for a locale the instance lacks, the 404 decided first, the guards |
| `PATCH /admin/divisions/reorder`                  | 3   | 2         | the body bounds, the stored order read back, the other set untouched                                                                                       |

The translations route had existed in the suite only as one line inside a search scenario.

## Three decisions recorded because the opposite reading is plausible

- **A locale the instance has not enabled is a 422, not a 400.** The request is well formed and the
  value is wrong. Which locales exist is an instance's configuration rather than a shape, so the path
  parameter takes any two to ten characters and the settings do the refusing.
- **The place is loaded before the locale is looked at.** An unknown id with an invalid locale is a 404,
  because a locale error there would tell a caller which locales exist about a place that does not.
- **An id outside the reorder's sibling set is a 400, not a 404.** The subject of that request is the
  set, not the id.

## Every 🔴 scenario was proved able to fail

Ten sabotages, each at an anchor asserted unique, each restored with `git checkout -- <path>` and the
tree verified clean after every one.

| #   | What was broken                                            | What went red                                                         |
| --- | ---------------------------------------------------------- | --------------------------------------------------------------------- |
| 1   | the list's default sort loses the name tiebreak            | list S2                                                               |
| 2   | the create body opens                                      | the inherited `path`/`depth` scenario                                 |
| 3   | the update body opens                                      | PATCH S2 — a rename becomes a possible reparent                       |
| 4   | search stops requiring `q`                                 | search S1                                                             |
| 5   | the move body stops requiring `parentId`                   | move S1                                                               |
| 6   | the reorder stops checking the sibling set                 | the inherited reorder scenario                                        |
| 7   | the delete stops refusing a place that contains others     | the inherited delete scenario                                         |
| 8   | the translation is written without loading the place       | translations S4                                                       |
| 9   | the translation is written to the row instead of the store | translations S1, S2, S3 **and** the inherited Persian-search scenario |
| 10  | the seed's level union is widened to include `CITY`        | POST S9 — the uniqueness claim                                        |

Sabotage 9 is the one worth keeping: writing the localized name onto `division.name` is the shape a
"simplification" would take, and it reddens the search scenario on the _other_ endpoint — which is the
argument for one shared translation store rather than a column, made by a test rather than by a comment.

## Fast check

| Command                               | Result                    |
| ------------------------------------- | ------------------------- |
| `npm run typecheck`                   | clean, all four tsconfigs |
| `npx vitest run test/endpoint/admin`  | 56 files, 920 passed      |
| `npx vitest run test/endpoint/_meta/` | 21 files, 146 passed      |

The file itself: 52 passed, 0 skipped.

`npm run gen:inventory` was run to validate the front-matter and reverted: the nine rows come back
complete (9 · 8 · 5 · 6 · 5 · 6 · 6 · 5 · 6 scenarios, all ticks) and the generated files are the
coordinator's.

No benchmark (rule 7). `DELETE` carries a `notBenchable` reason; the rest are benchable and omit `perf`.

## One environment note for the coordinator

My first run after the two-day pause hung with no output for eleven minutes. The cause was not the
suite: **`qc-wt4-redis` had exited when the machine came back, and `buildApp()` blocks on the Redis
connection with no timeout.** `docker start qc-wt4-redis` and it ran in seven seconds. `qc-wt5-redis`
was down too. Worth knowing because the failure mode is silence rather than an error, and a lane that
read it as a slow suite would wait a long time.

## Issues filed, scenarios skipped

None and none. Every scenario runs. The registry observation is the same one already filed as #944 from
!196 — this bundle is the second instance of it and is fixed here the same way, in the titles.
