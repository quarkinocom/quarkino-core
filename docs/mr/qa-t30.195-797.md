# T30.195 — A field list worth naming

Endpoint QA for the five `/admin/field-sets` routes. Five scenario documents, one endpoint test file,
33 scenarios of which 1 is skipped against a filed defect. No file under `src/` changed.

Closes #797.

## What the bundle found

🔴 **#954 (low) — renaming a set onto an existing key answers 500, on a route that declares 409.** The
create path catches the unique violation and answers `409 field_set.key_exists`; the update path does
not, so a raw Prisma error escapes. Nothing is corrupted: the write is inside `$transaction`, so the set
and its owners roll back together, which is exactly the property AC4 is about and it holds. What is
wrong is the answer — an operator sees "Something went wrong" and the log carries a stack for an
ordinary mistake.

Skipped as S10 with the issue linked. S11 asserts the other half, the rollback, which is what makes the
500 the wrong answer to the right behaviour.

## 🔴 The finding I would rather report than the defect

**One of my own sabotages landed at a unique anchor and changed nothing, because my fixture could not
tell the two orders apart.**

The list defaults to sorting by `key` rather than `-createdAt`, deliberately: a set is picked from a
list by name. My first fixture declared `zebra` then `address` — where newest-first and alphabetical
give the **same answer** — so switching the default sort to `-createdAt` left the suite green. That
reads exactly like a test that works, and if I had stopped at "the sabotage did not redden it" I would
have concluded the ordering was unguarded and gone looking for a bug that was not there.

The fix is one line of fixture (declare `address` first), and it is now load-bearing and says so in the
test and in the document. This is the third time in this round that the check _the sabotage applied_ has
been mistaken for the check _the sabotage changed behaviour_, and the two remain different questions.

## A set is applied by COPY, so every round-trip is into the OWNERS

This is the fact that shapes the whole file. A set's own row is not where an edit lands: each owner
keeps its own copy of the members in its config, under a slot chosen by the owner's **type** —
`subFields` for a content `GROUP`, `itemFields` for an `ALBUM` or a `GALLERY`, `subFields` on a spec key.

So asserting the set's row after an edit proves nothing about what a reader will see. My first version of
that scenario asserted `itemFields` on a `GROUP` and failed for the right reason. Two consequences worth
carrying:

- a scenario that assumes one slot name passes on the other kind of owner by accident;
- `usedBy` and the delete guard both count **content definitions and spec keys**, and one sabotage on
  that counter reddens three scenarios in three different endpoints.

## What the scenarios add

| Endpoint                        | Scenarios | Added over the existing suite                                                                                                                                                               |
| ------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /admin/field-sets/`       | 8         | the envelope, `details.fields` at the member's POSITION, the closed member schema asserted through the permission case, the condition's exact shape, the guards apart                       |
| `GET /admin/field-sets/`        | 6         | its first coverage: the `key` default order, the retired set, paging, the bad sort naming its alternatives, the closed querystring                                                          |
| `GET /admin/field-sets/{id}`    | 4         | `usedBy` across both surfaces, the seven-field key set, the 404                                                                                                                             |
| `PATCH /admin/field-sets/{id}`  | 11        | the round-trip into both owners' configs, the key rename on both surfaces, the audit row's contents, the force that does not open a retype, the route's own rate limit, the collision above |
| `DELETE /admin/field-sets/{id}` | 4         | the count in the refusal, the spec-only owner, the round-trip, the guards                                                                                                                   |

## Two contract facts recorded because the natural assertion is the wrong one

- **`details.fields` names the position**, `members.0.type`, not `members`. A scenario asserting
  `members` fails against a correct response.
- **A member's condition is `{ field, equals }` and nothing else.** An `op` key is refused rather than
  stored and ignored, which is what keeps an operator out of an expression language. My first attempt
  sent `{ field, op }` and was correctly refused.

## Every 🔴 scenario was proved able to fail

Ten sabotages, each at an anchor asserted unique, each restored with `git checkout -- <path>` and the
tree verified clean after every one.

| #   | What was broken                                         | What went red                                                        |
| --- | ------------------------------------------------------- | -------------------------------------------------------------------- |
| 1   | the in-use counter forgets the spec surface             | detail S1, PATCH S6 **and** DELETE S3 — three endpoints, one counter |
| 2   | the retype guard is removed                             | PATCH S5                                                             |
| 3   | removing a member no longer needs the force             | PATCH S3                                                             |
| 4   | the forced removal is not audited                       | PATCH S4                                                             |
| 5   | the owners are no longer re-applied, only the set's row | PATCH S2                                                             |
| 6   | the content owner is not re-pointed at the new key      | PATCH S6                                                             |
| 7   | the list's default sort becomes `-createdAt`            | list S1 — **only after the fixture was fixed**; see above            |
| 8   | a retired set stays in the list                         | list S3                                                              |
| 9   | the edit route loses its own rate limit                 | PATCH S9                                                             |
| 10  | the member schema opens                                 | POST S5 — a member arrives carrying a permission                     |

## Fast check

| Command                               | Result                          |
| ------------------------------------- | ------------------------------- |
| `npm run typecheck`                   | clean, all four tsconfigs       |
| `npx vitest run test/endpoint/admin`  | 57 files, 924 passed, 1 skipped |
| `npx vitest run test/endpoint/_meta/` | 21 files, 146 passed            |

The file itself: 32 passed, 1 skipped.

`npm run gen:inventory` was run to validate the front-matter and reverted: the five rows come back
complete (8 · 6 · 4 · 11 · 4 scenarios, all ticks) and the generated files are the coordinator's.

No benchmark (rule 7). `PATCH` and `DELETE` carry `notBenchable` reasons — the edit has its own
20-a-minute limit and a cost proportional to the instance, and deleting is not idempotent — and the
three reads omit `perf`.

## Issues filed, scenarios skipped

**#954** (low · `type::bug` · `area::api-contract` · `area::content`) — the 500 above. Not fixed here:
the repair belongs beside the create path's own catch and touches the shared service, which rule 4 puts
outside a QA bundle. One scenario skipped, naming it.
