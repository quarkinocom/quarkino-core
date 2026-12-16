# Wave 3 — R: races

> Running report for `qa/wave3-races`, branched from `1cd1cc08`. The plan is
> `docs/milestones/wave3-races.md`; this file records what was actually found and done.

## Owner decisions taken before the first commit

All three §7 recommendations were approved as written:

|          | decision                                                                                                                        |
| -------- | ------------------------------------------------------------------------------------------------------------------------------- |
| **#829** | a **redemption ledger**, claimed at order creation and released on cancel/expiry — `timesUsed` stays display-only               |
| **#863** | **409** on a second concurrent checkout; `Idempotency-Key` filed as IDEA-W3.1 rather than smuggled into a bug fix               |
| **#909** | **double opt-in for anyone who is not the authenticated owner of the address** — which also closes the account-enumeration side |

## Phase 1 — the vocabulary

### W3.1 — one unique-violation predicate · `6c4e6df9`

**The count was 26, then 28, then 57.**

`grep 'function isUniqueViolation'` found **26**. Two more were called
`isUniqueConstraintViolation`, which made **28**. And **29 more** were written inline in a `catch`
with no name at all:

```ts
if (typeof err === "object" && err !== null && (err as { code?: unknown }).code === "P2002") {
```

> **The name was the one thing that varied**, so the rule that replaces them is keyed on the
> comparison to the literal `"P2002"` — mechanical, and impossible to rename around. Inlining was
> not the rare case; it was the _majority_ of the population, and it is also the cheapest way past a
> rule phrased as "no function called X".

The five bodies were **not** equivalent: 21 duck-typed on `code`, two used `instanceof`, one typed
`code` as `string`, one read `meta.target`, one read `meta.driverAdapterError.cause`. The shared
predicate is therefore the **union** of all five, so no caller can lose behaviour by adopting it.

🔴 **The one copy that could not be swapped.** `subscription.service.ts` had a body answering the
SPECIFIC question — _is this the one-active-per-category index?_ — under the GENERIC name, and its
own docblock warned that a handler turning every P2002 on that table into "you already have a
membership" would one day say that about something else. A blind de-duplication would have made
that warning come true. It is now `isOneActivePerCategoryViolation`, built on
`isUniqueViolationOn` / `isUniqueViolationOnAll`.

**What the copies cost, measured:** three of the four admin writes in #842 have no catch at all, so
a caller that loses a race gets a raw Prisma error as a **500** where the contract documents 409 or 404. The fourth does catch. Nobody decided they should differ — there was nothing to import.

`test/endpoint/_meta/db-helpers.test.ts` keeps it single in four clauses, each sabotage-verified.
**Its second clause caught two wrappers I had left behind while writing it.**

### W3.2 — the concurrency contract, and the proof · `91a0db2e`

`docs/concurrency-contract.md` names the four idioms that already existed here, with the criteria
for choosing and the reference implementation of each:

|       | idiom                                           | reference                                              |
| ----- | ----------------------------------------------- | ------------------------------------------------------ |
| **A** | conditional write; `count === 0` is the refusal | `moveUnitAvailability`, `reservation.repository.ts:97` |
| **B** | insert first, catch the violation               | `recordReceipt`, `receipts.service.ts:20`              |
| **C** | `SELECT … FOR UPDATE`                           | `claimOrderRefund`, `refund-claim.ts:173`              |
| **D** | conditional write + recovery read               | `raiseSeriesFloor`, `numbering.service.ts:245`         |

✅ **Postgres verified.** `updateMany` emits one guarded `UPDATE` carrying both predicates, so idiom
A is safe here and the nine repairs that depend on it can proceed. (Prisma #28840 / #10207 report the
predicate being dropped on **MySQL**; #8612 reports a SELECT-then-UPDATE shape.)

🔴 **AC3 was vacuous twice.** "The emitted UPDATE carries the precondition" passed against the exact
unguarded statement it exists to catch, two versions running:

1. v1 tested the **whole statement** — which contains the column in its `SET` clause;
2. v2 took **everything after `WHERE`** — which runs into `RETURNING` and its full column list.

The clause is what lies **between** the two keywords. A race producing one winner is not the proof
either: eight concurrent updates can serialise by accident on a fast machine, which is why the SQL
is read as well as the outcome.

### W3.3 — the claim registry

`test/endpoint/_meta/claim-sites.test.ts`. **40 declared sites** across 26 files and 20 models, each
carrying one of `conditional` · `insert-first` · `row-lock` · `recovery` · `last-write-wins` ·
`check-then-act`, and a reason. Plus **9 `OFF_CENSUS` rows** for the reported defects the census
cannot see, because their read and write live in different modules.

> 🔴 **The census is wrong in both directions, and that is the method, not an apology.** The
> verification row was picked _before_ the list was produced — `raiseSeriesFloor` — and it is a
> false positive: its identity write is the recovery branch of a fully conditional raw `UPDATE`.
> And only **three of the twelve** reported issues land in the census at all.

## Phase 2 — money and identity

| task            | issue        | commit     | what it was                                                                                      |
| --------------- | ------------ | ---------- | ------------------------------------------------------------------------------------------------ |
| **W3.4**        | #882         | `ae8f8511` | the Stripe event is claimed before it is handled, and released if it fails                       |
| **W3.5 · W3.6** | #884 · #1019 | `142b07bc` | the payment attempt's status moves into the `WHERE`, and `changed` becomes the database's answer |
| **W3.7**        | #1018        | `aea639cb` | an OTP code is spent, not marked used                                                            |
| **W3.8**        | #909 · #908  | `54a84ad2` | the opt-in branch is chosen by who is asking                                                     |

### W3.4 — #882

The table's primary key already WAS the provider's event id, so the constraint that decides the
race was there the whole time. Only the order of two statements was wrong. `releaseWebhookEvent` is
the half that is easy to get wrong in the safe-looking direction: a claim that outlives a failed
handler is worse than no claim, because Stripe's retry then finds the row and is told the event was
handled — a payment acknowledged by a system that never settled the order, with nothing red
anywhere, because the table is telling the truth.

S6 and S7 were raised from three concurrent deliveries to **eight**. A fixed endpoint gets stronger
under more concurrency, where the defect's own measurement had to be "more than one, and the exact
number is the machine's".

> 🔴 **S9 changed sides.** It was filed as a defect — the failure path duplicating its event — on
> the strength of a docblock claiming every path was idempotent without the processed-event table.
> The docblock was wrong; the code is not. Stripe event ids are stable per event, so a replay
> carries the same id and the claim stops it; two different ids are two different declines, and an
> order history showing one of them would be hiding the other. **A comment that overstates a
> property is worse than no comment — the next reader stops looking for the thing it promised.**

### W3.5 · W3.6 — #884 and #1019

Two adjacent functions, the same three lines each. #1019 had no reproduction at all, which is why it
outlived its twin — and nothing about the payment row ever looked wrong: one attempt, status
CLAIMED, one `claimedAt`. **The damage was entirely in what `changed` caused**, which is why a test
over the CONSEQUENCE is the only one that would have caught either.

### W3.7 — #1018

Eight simultaneous verifications of one code produced **eight sessions** — not eight attempts, eight
refresh tokens, on an account whose owner received one code. The user-row race three lines above was
always correct and reasons about exactly this shape in a comment; the token write beneath it had no
such reasoning.

The loser gets the same answer a wrong code gets, deliberately: a distinct status would say the code
was RIGHT and somebody else was faster, which is a different fact and not one this endpoint should
share. R5 had been written out and skipped as the acceptance test for this commit.

### W3.8 — #909 (and #908, for free)

Not a race. One sequential request, from anyone who knows an address, restored its owner's withdrawn
marketing consent — silently, because the immediate branch sends no email. The branch is now chosen
by whether the **requester** is that account, compared by id and read from `authUserId` so a
deactivated session cannot take it.

That closes **#908** in the same motion, and #908 is why the already-subscribed short-circuit
changed too: an unauthenticated caller is answered `pending` whatever is true, or the endpoint is an
oracle for "does this address have an account here".

> 🔴 **`spec:diff` cannot see this one.** The schema is unchanged — `status` was already
> `pending | subscribed` — and what changed is which value a stranger gets. Recorded by hand in
> `docs/api-versioning.md`, because a contract change the tooling is blind to is exactly the kind
> that needs writing down.

## Phase 3 — the commerce claims

| task      | issue | commit                                      | what it was                                                                          |
| --------- | ----- | ------------------------------------------- | ------------------------------------------------------------------------------------ |
| **W3.11** | #1029 | `2c1003be`                                  | one decision per claim item, and a change record that says so once                   |
| **W3.12** | #1003 | `a6486f46`                                  | the preview nonce is claimed before the apply                                        |
| **W3.13** | #892  | `f3a7fab4`                                  | a card is revoked once, and a card the gateway killed stays killed                   |
| **W3.9**  | #863  | `c1d1e1a5`                                  | the cart's holds move to the order, and the move is the claim                        |
| **W3.10** | #829  | `91cc2e23` `643459ba` `8a6c67c0` `5067edef` | the redemption ledger, the rulebook lock, and the clock that makes a held claim safe |

### W3.11 — #1029

The lost write was the smaller half. `captureChange` was handed the item read
**before** the transaction opened, so both winners' records said the item left PENDING: two
exclusive exits from one state, on the surface a dispute is settled from.

> 🔴 **`organization-scope-parent-reads` caught the first version of the fix.** The new read
> addressed `ClaimItem` by id alone, and ClaimItem inherits its organisation from Claim. It _was_
> safe — the id came from a claim `requireClaim` had already narrowed — and the registry cannot see
> that, because the narrowing lives in an EDGE and its instrument inspects a NODE. Rather than
> exempt it, all three statements carry `claimId` beside the id: the same safety, visible instead of
> argued.

> ⚠️ **The re-read of `before` cannot be sabotage-verified on its own.** With the claim in place
> only the winner reaches `captureChange`, and the winner's stale `before` and its fresh one are the
> same value — so breaking that line leaves every test green. It is kept as defence in depth and
> **written down as such in the code**, rather than left looking like something a test is watching.

### W3.12 — #1003

The nonce is claimed before the apply, with the token hash in the `WHERE` so a stale token cannot
take a nonce that has since been reissued. The loser gets **400** — what a never-previewed job gets
— and deliberately not 409: "your token was valid and somebody was faster" is a fact about a secret,
and this endpoint already refuses to distinguish an expired preview from a wrong one for that
reason. It also means no contract change, since 409 was never declared here.

> ⚠️ **The claim is NOT given back when the apply throws — the opposite of W3.4's answer.** A
> webhook must be retried, because its event is the only notice we will get. An import must not be:
> `applyImport` may have written part of the file, and re-running a partially applied import is the
> damage the nonce exists to prevent. Same question, opposite answer, and the reason is the domain
> rather than the pattern.

### W3.13 — #892

The claim is taken **before** the gateway call and given back if it throws — which preserves the old
comment's requirement exactly (a gateway that fails leaves the mandate ACTIVE) while adding the one
thing the old order could not give: that the gateway is called once.

S6b is new. The reported shape is two **sequential** deletes, and a check-then-act passes that on a
slow enough machine.

### W3.9 — #863

**The mechanism already existed.** `transferHoldToOrder` has been the order desk's way of moving a
hold since T39.4c — a conditional update with its guard in the `WHERE` and a docblock explaining
why. The storefront checkout simply never used it, so an order created from a cart left its holds
belonging to the **cart**. Adding `cartId` to that guard makes the move a claim, and closes a second
latent problem: an abandoned checkout's stock was being released on the cart's expiry rather than
the order's.

## The #829 decision, twice

§7.1 recommended a redemption ledger and the owner approved it. Building it surfaced two facts the
recommendation had been made without:

1. 🔴 **`D50.2` says the opposite, on purpose.** `coupon-release.service.ts`: _"There is no
   `CouponRedemption` table and there deliberately is not going to be one"_ — both gates derive
   their counts from paid orders carrying the code, so detaching the code restores the entitlement
   **by construction**, with no second source of truth to reconcile. #284 has an invariant test
   behind it.
2. 🔴 **Nothing cancels an abandoned order.** The reservation sweep releases the stock hold and
   leaves the order PENDING forever — so "released on cancel/expiry" had no mechanism, and a claim
   taken at order creation would never be released.

Put to the owner with those two facts, the decision was re-affirmed as **the full ledger, plus
making the sweep cancel the order**. Recorded here because the second decision is a different
decision from the first: it knowingly reopens D50.2.

> And a third fact that shapes the build: **a ledger does not by itself close the race.** "At most N"
> cannot be expressed as a unique constraint, so the count-and-insert still needs a lock on the
> coupon row. The ledger's value is the lifecycle and the record, not atomicity.

### What the build changed about that third fact

🔴 **The lock is the RULEBOOK, not the coupon.** A cap may be scoped to one code or to the whole
campaign (M55 T55.4d). Locking the coupon row serialises the per-code caps and lets two **different
codes on one rulebook** race straight past the campaign-wide one — the same defect one level up, and
invisible to any test that uses a single code. Every coupon belongs to exactly one rulebook, so one
lock covers all four caps.

### The cap is now decided twice, so it had to be written once

`rules/caps.ts` holds the arithmetic; `USAGE_LIMIT` and `ONE_PER_CUSTOMER` delegate to it and so
does the claim. A claim that re-derived `maxTotal` would be a second answer to one question, and the
day they disagreed **the cart would quote a discount the checkout refuses** — worse than the race,
because it is not a race: it happens to everybody.

`test/endpoint/_meta/redemption-caps.test.ts` pins which rule types are count-decided. A fifth
counting rule added without wiring the claim would be enforced at the cart and unenforced at the
claim — #829 again, for one rule, silently.

### What the build found that the plan had not

🔴 **The auto-cancel was already three-quarters built.** `guard.payment_unsettled` was defined in
M29 — _"No money has settled — what an auto-cancel of an unpaid order needs"_ — and referenced by
nothing. `order_transitions.auto_after_minutes` was a column no row filled.
`runDueAutoTransitions` swept an empty set, and a worker ran it on a schedule. **Four pieces of one
feature, all present, none joined**, so the expiry is three `UPDATE`s and a seed edit rather than a
service.

🔴 **Every applied code is claimed, not just the first.** The order records one code on its column
and the rest on the snapshot, and a cap is per code — counting only the first left codes 2..n of a
stacked promotion uncapped. That is a second hole the ledger closed on the way past.

🔴 **A behaviour change inside the backfill.** The join is `orders.coupon_code = coupons.code`, a
value join, so an order whose coupon was deleted joins to nothing. Until now it still counted, which
means **a deleted-and-recreated code silently inherited every redemption ever made against the old
one.** It no longer does.

### Two decisions left open rather than taken quietly

- **`refund`** gets no release. `cancel_paid` returns the use because the sale is undone and the
  pieces are restocked; a refund leaves the order standing and the goods may not come back. Whether
  a refunded customer keeps their promotional entitlement is a commercial question nobody has been
  asked, so it keeps today's answer.
- **`abandon_draft`** gets no release, because a draft claims nothing until finalisation. An effect
  that can never do anything later reads as evidence that a draft does claim.

## Phase 4 — the answers a lost race gives

|           |      |                                             |                                                           |
| --------- | ---- | ------------------------------------------- | --------------------------------------------------------- |
| **W3.14** | #842 | `888f75db` `6edc0b33` `5d8f93b5` `8ae93b80` | the pre-check disappears; it does not move into a catch   |
| **W3.15** | #808 | `ff1bffb4` `8a1e6ccb` `9a7f28fb`            | a transaction makes one save atomic, not two serialisable |

### W3.14 — #842

**Three reported, five on reading, 175 by one census, 62 by the right one.**

The issue named three broken sites and a positive control. A regex census over services "that
pre-check and then write with no catch" returned **175** — the whole admin write surface, because
most pre-checks guard permission or validity rather than the fact the database enforces. The number
that meant something came from a call SHAPE instead of an intent: `prisma.X.delete({ … })`, not
`deleteMany`, throws on a vanished row. **Sixty-two of them.**

> 3 → 5 → 175 → 62 is a sequence about the instrument, not about the code.

**The repair is not a `catch` where a delete is concerned.** `deleteIfPresent` — idiom A applied to
a delete — makes "already gone" a count. The pre-check **disappears**, so there is no window between
asking and answering; and where it was doing the organisation narrowing, folding it into the `where`
makes that narrowing structural. A delete aimed at another tenant's coupon now removes nothing, and
that is asserted.

Where the read is load-bearing it STAYS and only the write's refusal is mapped — three sites, three
different reasons, each stated at the site.

🔴 **`P2025` appeared zero times in `src/`** while six scenarios in four test files pinned it
escaping to the client as a 500. The tests had recorded the defect for weeks; there was nothing to
import.

🔴 **Three sabotages, three findings.** Breaking the campaign update's new arm left the whole file
green — _a repair that keeps its pre-check cannot be verified by a sequential test_, because the
pre-check answers first. The raced scenario written to cover it then failed on one run and passed on
the next — _a reproduction that works sometimes reports the defect as fixed most of the time_ — so
the interleaving is now FORCED by wrapping the repository read to delete the row on its way back.

`test/endpoint/_meta/conditional-deletes.test.ts` enumerates the remaining 56 by **member**. The
scenario that skipped over this defect said "one of twelve call sites of that shape": it named
nothing, so it could not be checked or acted on, and it was low by fifty.

### W3.15 — #808

A transaction made each save all-or-nothing and did nothing about two of them. Under READ COMMITTED
both see the other's rows as absent, both delete, and the second insert violates
`(adminId, widgetKey)`.

🔴 **`SELECT … FOR UPDATE` is the wrong lock here** — an admin saving for the FIRST time has no rows
to lock, so two concurrent first saves collide exactly as before. That is the case a row lock looks
like it covers and does not. The lock is on the ADMIN, a name rather than a row:
`pg_advisory_xact_lock`, which `lockWallet` already uses.

🔴 **And the AC-3 scenario could not see its own over-fix.** Re-keying the lock to a constant — one
global lock for the whole instance — left it green, because a global lock produces identical correct
answers. Correctness is not the variable. It now asserts whether the other admin WAITS, with the
counter-check that the same admin's save does.

**AC 2 is not done and is not faked.** The endpoint is benchable again, but a bench record is a
MEASUREMENT: `perf:bench` boots the app against a seeded dataset, and inferring `successRate: 1`
from a green test would file a number nobody took. The `notBenchable` note stays and says exactly
that.

## Findings filed (six new issues + one correction)

|           |                                                                                                                                                                                                                                                                                  |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **#1077** | a wallet hold's status is read **before** the lock meant to serialise it — and the second DEBIT is stopped by the ledger's idempotency key, _not_ by the status check. **The guard that looks like the guard is not the one holding.**                                           |
| **#1078** | 🔒 **critical** — the last-admin guard is a COUNT then a write. Two concurrent demotions of the last two admins both pass, and the instance is left with nobody who can undo it. Every other defect in this family is recoverable by an operator; this one removes the operator. |
| **#1079** | `transitionOrder` and `transitionClaim` resolve the legal moves from the state they read, run the effects, then write. **The inner half of #882**, reachable from the admin route as well as the webhook.                                                                        |
| **#1080** | 💳 `chargeMandate` checks ACTIVE, calls the **gateway**, then writes — the widest possible window, on a card.                                                                                                                                                                    |
| **#1081** | 🔒 a personal-data export can be collected twice and built twice; "download once" is the property the feature is sold on.                                                                                                                                                        |
| **#1082** | eight job/state starts write RUNNING with no claim — while `runDocumentRender`, three lines from one of them, is the model answer.                                                                                                                                               |
| **#842**  | commented: a **fifth** site, `updateOrganization`, in a module that had never read the other three.                                                                                                                                                                              |

## Instrument failures worth keeping (for `lane-contract.md` at W3.16)

🔴 **`pgrep -x node` cannot see a running vitest.** Vitest renames its main thread, so
`/proc/<pid>/comm` reads `MainThread` and an exact-name match on `node` returns **zero** for the one
process class the check exists to detect. Measured: two full suites alive in this worktree at once,
13 minutes and 2 minutes elapsed, and the check reported _free_. The lane contract currently
recommends that check. What works is the command line **then** the working directory:

```bash
for p in $(pgrep -f "node.*vitest"); do c=$(readlink /proc/$p/cwd 2>/dev/null); case "$c" in "$PWD"*) echo "busy: $p";; esac; done
```

**Companions.** A foreground command that hits its timeout and is "moved to the background" is
**not killed** — it keeps running. And killing it later still produced `completed (exit code 0)`:
a task notification's exit code is the shell's, not the suite's.

🔴 **A window terminated by the wrong landmark, again.** My first census splitter took
`indexOf("{", start)` as the body's opening brace. A function with an object-typed **parameter**
(`extra: { bankRef }`) opens one first, so its body scanned as empty. The count was 43; with the
repo's own `test/endpoint/_meta/function-blocks.ts` it is **69** — and the 26 dropped sites included
`settlePaymentTransaction`, _the single most obvious instance of the shape being counted_.

🔴 **`join` warned and answered anyway.** The intersection came back as **11** next to its own
`input is not in sorted order`. With `LC_ALL=C sort` it is **21**. A partially-failing instrument
reports a number, not an error.

🔴 **A break text that CONTAINS its restore text makes the reverse swap ambiguous.** My guard
refused mid-sweep — correctly — and left the tree sabotaged until it was repaired by hand. Assert
both anchors are **disjoint** before applying the break, not just that each is unique (F16).

## Phase 5 — close-out

### W3.16 — the record

Three artefacts, one per place a finding has to survive the branch.

**`docs/milestones/lane-contract.md` — eight new sections.** Seven are the instrument failures
listed above, written up with the measurement that caught each. The eighth was found during the
close-out itself and is the one worth reading first: _a marker taken from the defect's vocabulary
survives the defect's repair_ (`4a-sexseptuagies`).

**`docs/api-versioning.md` — two rows.** #829's is a real meaning change with no oasdiff signature:
a coupon use is spent from the moment the order exists rather than from the moment it is paid, so a
second redemption against the last use now gets the `409` the cap always documented. The row states
what could not be made additive, and what bounds it — `cancel_unpaid`'s 48-hour clock, without which
a single-use campaign would die on its first abandoned tab. The second row is the opposite case,
recorded for symmetry: #842 and #808 changed no specification at all, and every one of their
endpoints behaves differently under concurrency.

The **`breaking-change` label applies** — #909's meaning change is on this branch and carries its
own row from phase 2.

### The exit criterion, and the deviation

The plan asked that the class `check-then-act` in `test/endpoint/_meta/claim-sites.test.ts` be
**empty** at close.

It is not, and that is stated rather than worked around. Eighteen rows remain, and every one of them
names **#1077–#1082 — six issues this wave FILED**, not inherited. Emptying the class means
repairing six further issues inside a wave scoped to twelve, and the honest options were to do that
work (out of scope) or to say so.

What is asserted instead is the property the criterion was reaching for:

| clause                                                   | what it catches                                                |
| -------------------------------------------------------- | -------------------------------------------------------------- |
| no row in **either half** names one of the twelve closed | an issue closed while the registry still calls its site broken |
| the class is still non-empty, floor 15                   | a close-out that empties the registry instead of repairing it  |
| the remaining owners are **exactly** #1077–#1082         | a seventh owner absorbed silently instead of filed             |

Sabotaged three ways, each firing exactly the intended clause: a `check-then-act` row re-pointed at
#829; a row for #842 re-added to the off-census half; a remaining row re-pointed at an unfiled
number. Restored with `git checkout --`, tree byte-identical.

### What emptied the off-census half, and why the row was never the guard

`OFF_CENSUS` carried nine of the twelve — the ones whose read and write live in different modules,
invisible to a per-block scan. It is empty now, and the emptying is where the eighth lane-contract
entry came from: its markers were drawn from the defects, and a fix is normally an addition, so the
marker survived the fix. #808's `deleteMany` appears exactly once before the repair and exactly once
after. #842's `isUniqueViolation` was the positive control's own symbol, and W3.1 put it in 44
service files.

The map stays, typed and empty, with the instruction a future row needs: **pin what the repair will
destroy.** What holds these nine repairs in place is the behaviour written for them —
`vanished-row-arms.test.ts`, the raced dashboard-layout scenario,
`coupon-redemption-lifecycle.test.ts`, and the `REPAIRED` list in `conditional-deletes.test.ts`,
which pins function names that exist only because of the repair.

### Suite

Full run after W3.14 and W3.15, before the close-out edits: **1054 files, 13 985 passed, 112
skipped, 0 failed** (17 minutes). The three close-out commits touch two documents and one meta-test;
that test and `gate-definition.test.ts` — the only test that reads the lane contract — were run
green afterwards, plus typecheck across all four tsconfigs.

### W3.17 — the gate

`TEST_WORKERS=4 npm run gate`: **10 of 10**, and **1054 files, 13 987 passed, 112 skipped, 0
failed** (18 minutes). The two extra tests against the earlier run are W3.16's own clauses.

🔴 **`spec:diff` is green here, and that is the evidence, not the reprieve.** It prints _"No contract
changes. No breaking changes."_ and exits 0 — on a branch carrying two behaviour changes that a
caller can observe. No path, status, field or enum moved, so oasdiff has nothing to compare. This is
the first time in this programme the step has been green on an API-affecting branch, and it makes
the case the rows in `docs/api-versioning.md` are for: the gate's silence is a statement about
shapes, and a meaning change is not a shape.

The `breaking-change` label is warranted and its four preconditions are met — every BREAKING row read
(there are none from oasdiff; both breaks are meaning-level), additive rejected in writing for #829,
the rows written, and **no client exists**, which is stated in them.

### Issues

Twelve carry `Closes` on this branch: **#863 #829 #842 #882 #884 #892 #908 #909 #1003 #1018 #1019
#1029**.

**#808 carries `Refs`, not `Closes`, and that is deliberate.** AC 1 and AC 3 are met and tested; AC 2
asks for a `perf:bench` record, and producing one means running the bench against the owner's dev
database. A record is a measurement — writing a plausible number instead would be the same defect
this wave exists to remove, one level up. What remains is stated in a comment on the issue.

## Pushed — MR !276, 2026-09-15

`qa/wave3-races` → `main`, **32 commits**, head `752db039`, labelled **`breaking-change`**,
`detailed_merge_status: mergeable`. Not merged — that is a separate decision.

🔴 **`closes_issues` returned an EMPTY list immediately after creation and all twelve about thirty
seconds later.** GitLab computes the set asynchronously, so the first read is not evidence of a
dropped ref — it is evidence the question was asked too early. Checked twice for that reason.

The twelve GitLab agrees it will close: #829 #842 #863 #882 #884 #892 #908 #909 #1003 #1018 #1019
#1029 — matching the list exactly, with no extras. **After the merge, diff the closed set against
these twelve rather than counting them** (#699: the description's reach is four, and the block it
dropped last time was a contiguous middle, not a tail). Every one of the twelve also has its own
commit carrying its own `Closes`, which is the vector that does not truncate.

## Merged — 2026-09-15, `3fa8f978`

`!276` merged into `main`. **33 commits, 0 stranded.** The merge commit's tree is **byte-identical**
to `63c493cd`, the commit the gate ran on — so the tree that passed 10/10 is the tree on `main`, and
the merge resolved nothing.

### What `Closes` actually executed

`node scripts/gitlab/closes-audit.mjs verify 276`:

> declared 12 · executed by this merge 12 · **by vector: description 0 · commit message 12 · by hand
> 0**

All twelve closed, none by hand. 🔴 **And the description's vector executed NOTHING.** Every one of
the twelve was closed by its own commit message. This is the first run in this repository where the
#699 tail-drop had no opportunity to happen — not because the description was shorter, but because
the description was never the mechanism. The habit of giving each issue its own commit is not
belt-and-braces; on this merge it was the only thing that worked.

### Labels

Twelve moved to `status::done`. **#808 moved to `status::blocked`, not `done` and not left
`in-progress`** — its code half is merged and tested, and what remains is one `perf:bench` run
waiting on a decision about the database rather than on engineering time. A comment on the issue
says exactly that.

The six this wave filed — #1077–#1082 — stay `status::ready` and own the eighteen `check-then-act`
rows the registry still carries.
