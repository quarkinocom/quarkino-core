# Round 4, lane C — the four ready defects

> Four issues, all `status::ready`, all real, none of them large. Three were found by this
> programme's own lanes in a single day, which is the argument for fixing them while the reasoning is
> still written down.

## The four

| issue    | what                                                                  | why it is not cosmetic                                                                      |
| -------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| **#562** | 106 i18n messages use `{{param}}`; the interpolator matches `{param}` | 106 user-facing strings render their placeholder literally                                  |
| **#572** | a `retain` classification's `link` is never executed                  | it cannot be wrong in a way anything notices — a guard that cannot fail                     |
| **#663** | a wall-clock budget in the main suite                                 | fails when the runner is busy, not when the code is wrong                                   |
| **#664** | test doubles are unverified claims                                    | a fake Redis with no `scan` made three invalidation tests pass while the bust could not run |

## Order, and why

**#562 first.** It is the only one a user sees. 106 messages is mechanical but not blind: the fix is
one of "change the interpolator" or "change the messages", and choosing wrongly breaks the other
population of strings. Count both dialects before deciding, and whichever loses, add the assertion
that stops a third dialect appearing.

**#663 second, because it costs a pipeline every time it fires.** The number that settles it:
`history-capture.test.ts` took **5451 ms on CI and 105 ms locally on the same commit** — a 52×
environmental spread against a 3000 ms budget. No threshold survives that. Assert the STATEMENT
COUNT — two, not five hundred, which is what T37.1b actually promises — or move the test under
`test/performance/` where the harness controls conditions. Note the current assertion also passes for
the wrong reason on a quiet machine: at 105 ms a 500-statement implementation has ~28× of headroom
before the clock notices, so the guard reports green on exactly the regression it exists to catch.
Two other main-suite tests carry the same exposure and are named in the issue.

**#664 third.** The mechanism already exists and is proven: `conventions.test.ts` diffs
`queue-mocks.ts` against the real queue module and fails NAMING what is missing. It caught two lanes
in one round. Generalise it — the Redis double first, since at least three caches bust by pattern
scan (`taxonomy-cache.ts:72`, `sale-rules-cache.ts:83`, and M46's page cache), so the exposure was
never limited to where it was found.

**#572 last**, and read it carefully before touching it: the whole point is that the link is never
executed, so there is no failing behaviour to reproduce. Write the test that would have caught it
first — a `retain` classification whose `link` names a column that does not exist should fail — and
only then fix the classification.

## The rule this lane exists to serve

Three of these four are **guards that could not fail**: a test double thinner than the real thing, a
budget that measures the machine, a link nothing executes. That is the same defect wearing three
costumes, and this repository has now been bitten by it four times in two rounds.

⚠️ So every fix here carries the same obligation: **break it and watch the new guard fail, naming the
problem.** A guard added to replace a guard that could not fail, and never seen to fail itself, has
changed nothing. And if the break does NOT fail the test, that is information — find the cause.

## Definition of done

- [ ] All four closed, each with the verification that the new guard fails when broken.
- [ ] #562: one placeholder dialect, with an assertion preventing a second.
- [ ] #663: no assertion in the main suite can fail because the machine was busy.
- [ ] #664: a double missing a method its code path calls fails a meta-test NAMING both.
- [ ] Green gate, all six commands unpiped with their exit codes read, plus the full suite.

## Scope

These four only. The remaining backlog items (#9, #10, #12, #126, #128) are `priority::low` and #128
is blocked on an upstream peer dependency. Anything new found goes to an issue, not into this branch.
