# #1083 — a claim over an empty list claims nothing

Branch `fix/1083-empty-hold-claim`, cut from `282a8d63`. Found while working #1078, whose added test
load surfaced it in a gate run.

> 🔒 **critical.** One-of-one inventory sold to several orders, and the losing customers are not
> told. It is #863's own repair: the window was narrowed rather than closed.

## The defect

#863 made the cart's holds the thing a checkout claims — read the ids, then move each one inside the
order's transaction, where `transferHoldToOrder` matches only a hold this cart is **still** holding.
A second checkout finds the hold gone, gets nothing, and the order rolls back.

**An empty list has no such moment.** The loop body never runs, no conditional write is attempted,
and the order commits. The checkout that claimed nothing was indistinguishable from the one that
claimed everything it asked for.

The window sits between two statements that are far apart:

1. `holdCartForCheckout` deliberately keeps a piece **this same cart** already holds, so a retried
   checkout does not lose its own hold — which is also what lets every concurrent caller past it;
2. `listCartHolds` runs later, and a caller reaching it after the winner's transfer has committed
   sees `cartId = null` and gets `[]`.

## How it was found, and why the old scenario missed it

`create.test.ts`'s S4b fires eight simultaneous checkouts and asserts exactly one order. It passes on
its own — eight callers fired together all read the ids before any of them commits. It failed once in
a full-suite gate run, where the load spread them out.

| experiment                                        | result                             |
| ------------------------------------------------- | ---------------------------------- |
| the scenario alone, three times                   | green                              |
| the whole `test/endpoint` directory, twice        | green                              |
| a uniform 120 ms delay **after** the hold-id read | green                              |
| a uniform 150 ms delay **before** it              | green                              |
| callers **staggered** 0–420 ms across the window  | **four** `201`s, deterministically |

A uniform delay reproduces nothing: all eight wait together and then read together. **The stagger is
the reproduction**, and its source in production is ordinary request scheduling.

🔴 The file's own docblock said _"the concurrent case is fine — ten consecutive runs of two
simultaneous checkouts gave `201/409` and exactly one order, ten out of ten."_ Ten out of ten was a
measurement of the timing, not of the property. That paragraph is corrected in place rather than
deleted, because the reasoning it records is the thing worth not repeating.

## The repair

**Coverage**: every piece this checkout needs must still be held by this cart when it claims. The
read now carries `productEntryId`, so the question can be asked at all.

Neither weaker form survives, and both were tried:

| form                                | what it passes                                                                     |
| ----------------------------------- | ---------------------------------------------------------------------------------- |
| a COUNT — "as many holds as pieces" | a cart that lost the piece it needs and kept a stale hold for a line since removed |
| EMPTINESS — "the list is not empty" | the same cart                                                                      |

That state is reachable rather than theoretical: `removeCartLine` deletes the line and leaves the
reservation, and a hold can leave `ACTIVE` on its own through the TTL sweep, between the availability
check and the claim.

## The scenarios

`test/endpoint/checkout/hold-claim.test.ts` forces the interleaving instead of firing callers and
hoping. The loser is blocked inside the gap — past the availability check, which passes for it
because the piece is still its own cart's — and released after the winner commits. Same state every
run.

Three clauses: the loser is refused; a piece it needs is gone while a hold it does not need remains
(the one that separates coverage from a count and from an emptiness test); and a non-vacuity clause
that runs with nothing blocked, so the gate is not what is deciding.

## Sabotage

| #   | break                                            | fired                               |
| --- | ------------------------------------------------ | ----------------------------------- |
| S1  | the coverage check removed (the defect restored) | the blocked-loser scenario          |
| S2  | coverage weakened to a COUNT                     | the discriminating scenario         |
| S3  | coverage weakened to an emptiness test           | the discriminating scenario         |
| S4  | the claim itself removed, leaving only coverage  | all three, plus both #863 scenarios |

🔴 S2 and S3 fired **nothing** on the first sweep. The commit message already claimed coverage was
better than both, and no scenario in the file could tell them apart — the claim was a reason, not an
assertion. The discriminating scenario was written for exactly that gap, and the sweep was re-run.

## Gate

`TEST_WORKERS=4 npm run gate`: **10 of 10** — **1055 files, 13 990 passed, 112 skipped, 0 failed.**

`spec:diff` prints _"No contract changes. No breaking changes."_ and exits 0, which is why the row in
`docs/api-versioning.md` is written by hand: nothing in the specification moved, and the change is in
what the endpoint does under concurrency.

The run that found this defect failed at `test` on `S4b`. It passes here, and it passes for a reason
rather than by a kinder schedule — `hold-claim.test.ts` holds the interleaving open deliberately, so
a regression fails on every run instead of on a loaded one.
