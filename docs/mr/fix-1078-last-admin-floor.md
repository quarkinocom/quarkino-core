# #1078 — the administrator floor

Branch `fix/1078-last-admin-floor`, cut from `282a8d63`. The running log; the merge-request body is
assembled from it.

> 🔒 **critical.** Every other defect in family R costs money or a duplicated side effect, both
> recoverable by an operator. This one removes the operator: the instance is left with zero active
> administrators, and the same guard then refuses every attempt to promote somebody back. Recovery
> is a database console.

## The defect, measured

`deactivateUserIfAllowed`, `demoteAdminIfAllowed` and `softDeleteUserIfAllowed` each count the active
administrators, refuse at one, then write — inside a transaction, which is not serialisability. Under
READ COMMITTED every concurrent caller counts the same population, every one passes, and every one
writes.

**Eight concurrent demotions of eight administrators left ZERO.** So did eight deactivations, and
eight erasures. Sequentially the same calls stop correctly at one, which is why nothing had caught it.

## The repair

An instance-wide, transaction-scoped advisory lock — `lockAdministratorFloor` — taken **before the
first count**, in every path that can remove an administrator.

**Not `SELECT … FOR UPDATE`.** An administrator stops being one when their `users` row changes
(demoted, disabled, erased) _or_ when a `role_assignments` row changes (the grant revoked, or given
an end date). Locking the admin rows serialises the first mechanism and does nothing about the
second, so the two halves of one invariant would still race each other. What has to be serialised is
the **question** — who can administer this instance — and a question is a name rather than a row.

**One global key on purpose.** Unlike #808's per-admin lock, this invariant is about the size of a
set, so a narrower key is a lock that does not hold. The cost is that administrator removals
serialise with each other: a handful of operations in a system's lifetime.

The guard itself was written out **three times, identically** — forty lines, comments included. It is
one `administratorFloorRefusal` now, because three copies of one rule is three places to forget it.

## The second door

`assertFloorSurvives` guards the same invariant on the ROLE path, and it is the better-looking guard:
it counts AFTER the write, inside the transaction, deliberately, so that it cannot be defeated by a
way of losing a holder nobody modelled. What it cannot see is another transaction. Its `holdersBefore`
was also counted OUTSIDE the transaction — a number about a moment that had already passed.

All four sites now take the same lock first and count inside it.

## What the tests cost to get right

Three scenarios in this branch were green for the wrong reason before they were right, and each is
written up in `docs/milestones/lane-contract.md`.

| the scenario                                    | why it was wrong                                                                                                                                    | what replaced it                                                                                                     |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| eight callers through **three doors** at once   | passed against a lock keyed per door — eight split three ways leaves at most three racing, and the doors differ in latency by an order of magnitude | the **boundary**: two administrators, two callers, two doors, eight rounds. Fails on round 0 under the same sabotage |
| a **stall** injected into the role guard        | flaky — pass, fail, pass. The caller does four queries before opening its transaction, so a wider window does not make the meeting happen           | a **rendezvous**: neither caller proceeds until the other has arrived                                                |
| the rendezvous installed on `countFloorHolders` | the count that decides is made inside the guard's own module and never crosses an export binding                                                    | wrap `assertFloorSurvives`, the function the caller imports                                                          |

Under a lock that holds, the rendezvous is never completed and each caller falls through its grace
period. **That cost is the assertion**: the meeting failing to happen is the fix working.

## The registries

`test/endpoint/_meta/administrator-floor.test.ts` is new: a block that calls either floor guard must
contain `lockAdministratorFloor`. Seven places have to remember one rule and forgetting it is silent
— the code compiles, every sequential test passes, and the instance locks itself out the day somebody
double-clicks. Its non-vacuity clause pins the seven MEMBERS, not a count.

Two existing registries refused the branch, and **only one of them found a real problem**:

- `grant-expiry-reads` reported `administratorFloorRefusal` as reading a grant without accounting for
  its expiry. It does: the extraction moved `...UNBOUNDED_GRANT` into a named const and the scan is
  textual, so the token left the block. Neither obvious repair is acceptable — a
  `DELIBERATELY_UNFILTERED` entry would be a false reason in a registry of reasons, and the token in a
  comment is the guard agreeing with a word. The rule now resolves one level: a const **defined in the
  same file** whose own definition is expiry-aware. Same file only, because a name resolved across
  modules is one this scan cannot check.
- `role-lookups` pins reads by `file:line`, and **seven** pins moved — from one added import line and
  four inserted guards. Each was re-read at its new position and carries the same reason. That is the
  design working.

`claim-sites` moves #1078's three rows from `check-then-act` to `row-lock`, which turned the W3.16
owners clause red and had to be edited deliberately — the machinery working rather than a nuisance.

## Sabotage

| #   | break                                     | fired                                                                                                                  |
| --- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| S1  | the lock is never taken                   | all four user-path scenarios                                                                                           |
| S2  | the lock is keyed per USER                | the demotion scenario                                                                                                  |
| S3  | one door forgets the lock                 | that door's own scenario — **not** the cross-door one, which is what sent the cross-door scenario back to be rewritten |
| S4  | the guard refuses everything              | every scenario including non-vacuity                                                                                   |
| S5  | the role path stops taking the lock       | the rendezvous scenario **and** the meta rule                                                                          |
| S6  | a new floor-deciding path appears         | the meta rule, both clauses                                                                                            |
| S7  | the named filter stops being expiry-aware | `grant-expiry-reads`                                                                                                   |

Two predictions were wrong and are recorded as such: that the cross-door scenario would catch a
single door forgetting the lock (it does not — the per-door scenarios do), and that hard-coding
`holdersBefore` would trip something (it does not, and it makes the guard stricter rather than
weaker, so there is no hole behind it).

## Observation, filed rather than fixed

`organization-scope-reads`'s multi-caller clause hit its **15-second timeout** when all 33 `_meta`
files ran in one invocation. It passes alone and on a re-run. These rules run inside the gate's test
step under more load than that, so it is a flake waiting to fail a pipeline for a reason unrelated to
the code under review.

## ✅ Re-gated over `main` after #1083 landed — 10 of 10

`TEST_WORKERS=4 npm run gate` on the merge of `main` (`c810afef`, carrying #1083's repair) into this
branch: **10 of 10 — 1058 files, 13 999 passed, 112 skipped, 0 failed.**

Measured rather than assumed. The prediction below was that the one red test belonged to #1083 and
would go green once that landed; it did, and the run above is the evidence rather than the argument.

🔴 **The merge had one conflict and it is worth reading.** Both branches add a row to
`docs/api-versioning.md` before the same anchor, and both rows end with the same sentence — _"**No
client exists** — see the preamble to this section"_ — so git factored that line into the COMMON TAIL,
after the `>>>>>>>` marker. A keep-both resolution would have left this branch's row ending at _"a
client that did not was relying on a race"_ with its closing line gone, attached instead to the row
below. It would read perfectly well and would drop one of the four things the owner's rule requires
every row here to state. Resolved by replaying this branch's section over main's file, then asserting
the union in both directions: base 16 sections, each side 17, merged 18, and both rows carrying their
closing sentence.

## The gate run that found #1083 (historical)

`TEST_WORKERS=4 npm run gate` reached **9 of 10** and failed at `test`: **1 failed, 13 995 passed,
112 skipped, 1057 files.** The one failure is `checkout/create.test.ts` → _S4b — eight simultaneous
checkouts of one cart make exactly one order (#863)_, which returned **three** `201`s.

It is not this branch's code — nothing here is reachable from checkout — but it is not somebody
else's problem either, because this branch's new tests are part of the load that surfaced it. So it
was chased to a mechanism rather than re-run until green:

| experiment                                        | result                             |
| ------------------------------------------------- | ---------------------------------- |
| the scenario alone, three times                   | green                              |
| the whole `test/endpoint` directory, twice        | green                              |
| a uniform 120 ms delay **after** the hold-id read | green                              |
| a uniform 150 ms delay **before** it              | green                              |
| callers **staggered** 0–420 ms across that window | **four** `201`s, deterministically |

`#863`'s repair reads the cart's hold ids before the order transaction and claims each one inside
it. **An empty list claims nothing**: the loop body never runs, no conditional write is attempted,
and the order commits. A caller gets an empty list when it passed `holdCartForCheckout` — which
deliberately keeps a piece this same cart already holds, so that a retry does not lose its own hold
— and then read the ids after the winner's transfer committed.

Filed as **#1083** (`priority::critical`), with the reproduction. It is the lane contract's own
_enumeration over a set that is empty by construction_, in the repair that entry's wave shipped.

**Recommendation: repair #1083 on its own branch, before this one merges.**

🔴 _"repair"_ rather than _"fix"_ in that sentence is not a style choice. GitLab's closing grammar
has no negation and no notion of context: the word **fix** followed by an issue reference closes that
issue on merge, whatever the sentence around it says. This sentence said the opposite — that the
issue belongs to another branch — and the tracker would have closed it anyway, with the repair
unmerged. Caught by reading `closes_issues` on the open merge request rather than by reading the
prose.

**And the first correction did it again.** The note explaining the hazard quoted the offending phrase
verbatim as an example, so the document describing the trap re-armed it; `closes_issues` still listed
both. **A worked example of closing grammar cannot contain a live issue number** — describe the shape
in words, or write the reference as `#NNNN`. The check that catches it is mechanical, and it is the
one to run before every merge request:

````bash
glab api "projects/689/merge_requests/<iid>/closes_issues"
``` It is a defect on `main`
today, it is independent of #1078, and folding it in here would put two unrelated critical repairs
behind one review.
````
