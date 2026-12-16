# R6-A — M53, Test-Suite Economics & Developer Loop

**Read `docs/milestones/lane-contract.md` and `docs/milestones/R6-round.md` first.**

## What this milestone is, and why it changed shape

When the board was triaged this morning, M53 meant _the suite is slow_. By the evening it means
something else: **the suite is lying, in at least three known ways, and everything else this project
builds is verified by it.**

Three of its five high-priority issues were filed today, by lanes that found them while building
something else. None came off the board. That is the argument for running this first.

| issue    | what is wrong                                                                                                                                                                                                                           |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **#684** | `resetDatabase()` truncates a hand-written list of **131** table names; the schema declares **235** `@@map`s. `CASCADE` covers most of the gap — **a table with no foreign key at all is reached by nothing and survives every reset.** |
| **#682** | A module-scoped queue mock survives `resetDatabase()`, so a "nothing was queued" assertion may be reading the **previous test's** send.                                                                                                 |
| **#680** | The organisation-scope registry decides "organisation-aware" with `/whereForOrg\(                                                                                                                                                       | sqlForOrg\(/`— *the function calls the helper*. It cannot see a function that **receives** an already-narrowed`ScopedQuery`, so that case needs an exemption, and exemptions go stale silently. One did: #679, a live cross-organisation leak. |
| **#669** | `enterWith` leaks an injected request's actor into the enclosing test body, so the file passes only in one order.                                                                                                                       |
| **#30**  | The suite's real ceiling: `TRUNCATE` over a hundred tables in `beforeEach`, hundreds of files, one Postgres. Summed test time roughly **doubles** under parallelism.                                                                    |

Then the medium tier: **#22** test-impact selection, **#668** consolidating ~47 hand-rolled Redis
doubles, **#12** golden-fixture parity, **#10** the commerce capstone e2e. And two small ones,
**#126** and **#9**.

## Suggested order, and it is not the priority order

**#684 first, then #682, then #669.** These three are the same subject — _state that survives a
reset_ — and each one currently makes some other test's result meaningless. Fixing them first means
every measurement you take afterwards is against a suite that is telling the truth.

**#30 after them, not before.** It is the largest piece and it changes what every test may assume
about isolation. Doing it on top of a harness whose leaks are already closed is a much smaller
problem than doing both at once — and #684's derived truncate list is the natural input to a smarter
reset rather than a competitor to it. The issue says so.

**#680 whenever it suits.** It is independent, and it is the one that stops #679 recurring.

**#12 needs the owner's consent** (`PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION`) and is the proof
of #552's fix as much as a parity check. Ask for it when you reach it; do not run it early.

**#10 and #9 last.** Both are worth doing and neither changes anything the other lanes stand on.

## Things that will bite

**#684 AC 3 is the one that says how bad it was.** "It is derived now" is not evidence — **find the
tables that were surviving and name them in the MR.** The count is the finding.

**#682 AC 2 is the same shape**: prove at least one assertion was _failing to fail_, by reordering
two cases or enqueuing deliberately in the preceding one. A silent fix tells nobody how much was
wrong, and this is a suite the whole project trusts.

**Fix #682 in the shared helper, not per file.** Per-file discipline is precisely what already
failed. A global reset a file cannot opt out of by omission is the fix; anything else is the same
bug with better manners.

**#680's predicate must fail a function that accepts the parameter and does not apply it.** Accepting
is not the property; applying is. A predicate that cannot tell those apart would have passed
`listEntries` before #679 too, and would be worse than the regex it replaces because it would look
thorough.

**#30's four triggers.** `users_enrol_in_root_organization` writes a membership row no application
code touches; the two search-vector triggers and the root-organisation delete guard are the others. A
reset strategy that tracks "what the ORM wrote" misses all four. **Sabotage each one.**

**#30 and the concurrency tests.** Several tests commit inside their own transaction on purpose. If
your chosen strategy is transaction-rollback, it cannot support them — **name that limitation and
leave those files on the old reset** rather than quietly disabling the tests that catch the most
expensive class of defect.

**Before and after numbers, at the same worker counts, in the MR.** A performance change with no
before number is not done. Report CI separately from local; they have different bottlenecks.

## Your own trap, stated plainly

**You are the lane that changes the instrument. If you get one of these wrong, every other lane's
green means less than it did.** So this milestone has an unusual DoD line: **for each of #684, #682
and #669, show the failure existing before you fix it.** Not a description of it — a run.

And per the lane contract, twice over: **never run two suites in one worktree** (the tell is `57P01`,
not the test names), and a **sabotage script must assert that it changed something**, or an edit that
never applied reports as a pass.

## Start

`/do-milestone M53` — breakdown into `docs/milestones/M53-test-suite-economics.md`, task ids
`T53.n`. Present it and wait for approval.
