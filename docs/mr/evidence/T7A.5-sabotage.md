# T7A.5 — sabotage, and a test that passed on the broken code until the fixture changed

Three breaks against the committed T7A.5 tree (`b2be8bd8`), each predicted by
name first, each restored with `git checkout --` and verified by `sha256sum -c`.

Baseline: **24 passed** across `password-reuse-window.test.ts` (4),
`password-policy.test.ts` (14) and `survivor-sort-totality.test.ts` (6).

---

## Sabotage O — revert the reuse CHECK alone

`assertPasswordAcceptable`'s `orderBy` back to `{ createdAt: "desc" }`, the
prune left correct.

**Predicted: AC 2's end-to-end case fails, AC 1's prune cases stay green, and
the static sweep names `password-policy.ts:168`.** The two sites must fail
DIFFERENT assertions or the tests are not separate.

**Got: 2 failed | 22 passed.**

```
× 🔒 every survivor- or victim-selecting query ends on a total column
× refuses a password inside the window, through the change endpoint
```

## Sabotage P — revert the PRUNE alone

The mirror. **Predicted: AC 1's eviction case fails, AC 2 stays green.**
**Got: 2 failed | 22 passed** — and they are the other two:

```
× 🔒 every survivor- or victim-selecting query ends on a total column
× evicts by the total order, never a row newer than one it kept
```

Note which AC 1 case does NOT move: "keeps exactly the window even when every
row ties" still passes, because the COUNT is right under either order. Only
_which_ rows survive changes, which is the defect.

## Sabotage Q — revert the site somebody already got right

Dropped `{ id: "desc" }` from `visitor-salt.service.ts`'s `NEWEST_FIRST`.

**Predicted: the sweep guard names that site and nothing else.** **Got exactly
that**, with the file and line:

```
these queries decide which rows are kept or destroyed and their order is not total, so a tie
leaves the choice to the query plan. End the sort on id or versionNumber:
  src/services/content/visitor-salt.service.ts:172 ends on `createdAt`
```

---

## The failing sets

|                                                      |  O  |  P  |  Q  |
| ---------------------------------------------------- | :-: | :-: | :-: |
| AC 1 — evicts by the total order                     | 🟢  | 🔴  | 🟢  |
| AC 1 — keeps exactly the window when everything ties | 🟢  | 🟢  | 🟢  |
| AC 2 — refuses a password inside the window (HTTP)   | 🔴  | 🟢  | 🟢  |
| AC 3 — accepts one that has aged out                 | 🟢  | 🟢  | 🟢  |
| AC 4 — every selecting query ends on a total column  | 🔴  | 🔴  | 🔴  |
| the four corpus rules around it                      | 🟢  | 🟢  | 🟢  |
| `password-policy.test.ts`, all fourteen              | 🟢  | 🟢  | 🟢  |

The last row is worth its own sentence. That file already tests the reuse
window, thoroughly, and **not one of its cases moves under either revert** — it
writes its history through `acceptPassword`, which hashes with argon2 between
rows, so every row lands on its own millisecond and the order is total by
accident. A suite can cover a feature completely and still be blind to the way
it breaks.

---

## The finding: the first version of AC 2 passed on the broken code

The behavioural cases were written first with an ordinary fixture — rows
inserted in order, ids ascending with them, timestamps flattened afterwards.
Under Sabotage O they **stayed green**.

That is not a fixture that was slightly too weak. It is the exact trap #696's
note describes and the reason AC 4 is static: a tie leaves Postgres FREE to
return either order and does not COMPEL it to return the wrong one. With ids
ascending in insert order, the broken query and the correct one return the same
rows — the backward index scan and the id tiebreak agree — so the test passes on
both, and would have been filed as evidence that the fix works.

The fixture now assigns ids that ascend **against** the insert order. That is
not a contrivance to make a test fail: an id is minted in the process while the
insert order is decided by the database, so two writers racing produce exactly
this, and it is the only arrangement in which the two sorts disagree at all.

Which leaves the honest statement of what these three files are worth:

> The behavioural cases are **evidence**, not proof — they fail on the broken
> code in this suite's environment. The static rule is what holds when the plan
> changes and they stop failing.

---

## Two things the derived corpus found that the issue's table did not

The issue named four survivor sites. The scan derives **18 files** pairing
`deleteMany` with `take:` and **15 bounded selections** inside them, and the
filter behind the issue's four was never written down. Classifying all fifteen
turned up:

1. **`evictIfOverCap` in `not-found.service.ts`** — the mirror image of a
   survivor selection. It picks **victims**, ordered by `dismissedAt`,
   `hitCount` and `lastSeenAt`, all three of which tie readily: one scan files a
   hundred paths with one `hitCount`, one `lastSeenAt` and no dismissal. Nothing
   is lost that the cap did not condemn, but which of two equally-ranked paths
   is destroyed was the query plan's choice. Fixed in the same commit.

2. **`list-query.ts` had already solved this class for every list in the
   application.** It appends `def.tiebreaker ?? "id"` to every order it builds,
   which is why six of the fifteen sites need no rule of their own — and why the
   four broken ones are precisely the queries that never went through a
   contract. The guard asserts that line is still there rather than trusting it,
   so deleting it un-excuses those six loudly.

---

## An instrument bug, found by disbelieving an offender list

The sweep's first run named two sites nobody had touched, including
`password-policy.ts:168` — which had just been fixed. The `orderBy` extractor
was reading by INDENTATION, so it ran past the end of the value and into the
next property: `select: { hash: true }` made a password history look as though
it sorted on `hash`.

A guard that reports the wrong site is one step from a guard that reports no
site. It reads the value by balanced brackets now.

---

## And a process failure worth recording

Sabotage O was first run against an **uncommitted** fix. `git checkout --` then
restored the file to `HEAD`, which still had the defect — so the "sabotage" and
the restore were the same edit, and the failures I read were the unfixed code's.

Nothing was lost, and the run was accidentally useful: it is what proved the new
fixture reddens both halves. But the rule exists for a reason and it is the rule
this branch has been quoting all along: **commit before breaking.** Recorded
here rather than tidied away.

---

## Restore

```
git checkout -- src/services/auth/password-policy.ts
git checkout -- src/services/content/visitor-salt.service.ts
sha256sum -c …/t7a5-baseline.sha256   →  all OK
```
