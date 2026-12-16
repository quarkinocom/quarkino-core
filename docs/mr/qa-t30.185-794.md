# T30.185 — Contact numbers, and the identity column left alone

Endpoint QA for the five endpoints of issue #794 (M54 T54.1, #557).

`docs/endpoints/scenarios/profile/{GET,POST}_me_phones.md` ·
`{PATCH,DELETE}_me_phones_id.md` · `POST_me_phones_id_primary.md` ·
appended to `test/endpoint/account/user-phones.test.ts` — 21 new scenarios.

**No defect found.** Criteria 1, 2, 3, 4 and 6 were already covered, criterion by criterion, against
M54 T54.1 in that file, and none of it is repeated. The three things this bundle contributes are
below.

## 🔴 Eighteen tests across five endpoints registered as covering nothing

The existing block is titled `"contact numbers (M54 T54.1)"` — **no em dash** —
and `_meta/conventions.test.ts` reads a file's endpoints out of its `describe` titles by splitting
on one. The bundle's generated "Current state" counted all five endpoints as reached by a test under
`test/endpoint/`, which was true of the file and false of the registry.

That is the fourth bundle in this lane where the same thing was true.

## 🔴 AC 5 was proved only in an integration test

_"Deleting a contact number an address references leaves the address standing with a null
reference — never a cascading delete."_ It was asserted in
`test/integration/user-phones.test.ts`, and B-AC2 asks for it at the endpoint level.

It is worth having there, because the invariant is enforced by a **relation** —
`Address.userPhone` is `onDelete: SetNull` — and the delete path in the service says nothing about
addresses at all. Somebody changing that relation to `Cascade`, or normalising the reference
differently, would delete addresses as a side effect of tidying a contact list, and no test in the
delete path would notice. The endpoint-level fixture is built through the routes and first asserts
that the address really does name the number, so it cannot pass on a fixture that never linked.

## What else the endpoint-shaped block adds

- **The list's `total` is scoped as well as its rows.** A list returning none of a stranger's rows
  while counting them has still said how many numbers that stranger holds.
- **`number` is not a sortable field**, and the refusal has its own scenario — an allow-list that
  accepts anything is not one.
- **The schema's length bound is the thing that stops a megabyte of text reaching the normaliser.**
  Both layers answer 400, so only the field map says which one did.
- **The primary swap is counted over the rows, with three numbers.** With two, a handler that
  _swapped_ the flag rather than clearing all of them would pass. And a refused promotion must leave
  the caller with exactly one primary — a handler that cleared its own before discovering the target
  was not its own would leave them with none, discovered the next time anything read it.
- **An edited number is re-normalised.** The create and the update are separate paths, which is the
  shape where one drifts; a number stored as typed would never match the same number saved through
  the create, and `(userId, number)` uniqueness would stop catching the duplicate it exists for.

## The five sabotages

Each anchor was asserted present **and unique** before being written, and restored with
`git checkout -- <path>`; `git status --porcelain src/` was empty after every one.

| #   | What was broken                                        | What went red                                          |
| --- | ------------------------------------------------------ | ------------------------------------------------------ |
| 1   | the delete removes addresses naming the number         | the new AC 5 round-trip                                |
| 2   | an edited number is stored as typed                    | the new re-normalisation round-trip                    |
| 3   | `findPhoneForUser` drops the `userId`                  | one criterion test and both new ownership scenarios    |
| 4   | the swap sets the new primary without clearing the old | two criterion tests and the new three-row count        |
| 5   | the swap is not scoped to the caller                   | four, including "promoting the one that already leads" |

🔴 **Sabotage 5's first anchor was refused for appearing twice**, which is the uniqueness assertion
doing its job: `WHERE "user_id" = ${userId}` occurs in two statements in that repository, and a
patch applied to the wrong one would have reported the scenario passing — the exact shape the lane
contract warns about. Widened to include the `SET` line, it applied to the intended statement.

## Counts

```
npm run typecheck                     4 tsconfigs, clean
npx vitest run test/endpoint/account  7 files, 153 passed
npx vitest run test/endpoint/_meta/  21 files, 146 passed
```

Five scenario documents, 21 new scenarios, all five endpoints ☑ scen · ☑ tests · ☑ green, and all
four write endpoints ☑ round-trip. `npm run gen:inventory` was run to verify the front-matter parses
and its generated artifacts were reverted — the coordinator regenerates them after the merge.

No `perf` block on any of the five: all are benchable after merge.

**No defect found, and no issue filed.**
