<!-- The merge-request description for `qa/wave3-races`, ready to paste.
     Assembled from wave3-races.md, which is the running log. Kept in the repo
     rather than a scratchpad so it survives the session that wrote it. -->

## Summary

Thirteen reported races, one shape: **a decision taken on a value the write does not carry.** A gate
counts, a guard reads, a check passes — and then a second statement writes against a world that has
moved. Under concurrency both callers pass the check and both write.

This branch closes twelve of them and gives the codebase the vocabulary to stop re-deriving the
answer: one unique-violation predicate where there were fifty-seven copies, one record-not-found
predicate where there were none, a written contract naming the four idioms that already existed
here, and two `_meta` registries that keep the classes enumerated rather than counted.

Six further defects found on the way are filed rather than fixed — including one `critical`.

## Scope

W3.1 – W3.17 of `docs/milestones/wave3-races.md`, 31 commits.

🔴 **Every closing issue has its own commit carrying its own `Closes`.** The description below
repeats the list for a reader, but GitLab executes only the first few refs it finds there — #699's
finding, and it dropped a contiguous middle block rather than a tail last time. After merge, diff
the closed set against the list; do not count it.

**Closes #882 #884 #1019 #1018 #909 #908 #1029 #1003 #892 #863 #829 #842.**
**Refs #808** — AC 1 and AC 3 are met; AC 2 asks for a bench record and a record is a measurement
(see _Behaviour_ below).

Filed while working: **#1077 #1078 #1079 #1080 #1081 #1082**, plus a fifth site commented onto #842.

## Key changes

### The vocabulary (W3.1 – W3.3)

|                                           |                                                                                                                                  |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `src/database/unique-violation.ts`        | one predicate, replacing **57** copies with five different bodies. The shared one is their union, so no caller's catch narrowed. |
| `src/database/record-not-found.ts`        | `P2025`, which appeared **zero** times in `src/` while six scenarios pinned it escaping to the client as a 500.                  |
| `src/database/claim.ts`                   | `claim` / `claimMany` / `deleteIfPresent` — idiom **A** with a name.                                                             |
| `docs/concurrency-contract.md`            | the four idioms that already existed here, with the criterion for choosing and a reference implementation of each.               |
| `test/endpoint/_meta/db-helpers.test.ts`  | the predicate stays single — keyed on the **literal**, because the name was the one thing that varied.                           |
| `test/endpoint/_meta/claim-sites.test.ts` | every identity-only write to a decision-bearing model is declared, with the idiom it relies on.                                  |

### The repairs

| issue          | what changed                                                                                                                                 |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| **#882**       | the Stripe event is claimed by an insert before it is handled, and released if the handler throws.                                           |
| **#884 #1019** | the payment attempt's status moves into the `WHERE`; `changed` becomes the database's answer, not the service's.                             |
| **#1018**      | an OTP code is **spent**, not marked used. Eight simultaneous verifies mint one session.                                                     |
| **#909 #908**  | the double opt-in branch is chosen by **who is asking**, not by whether the address has an account — which also closes the enumeration side. |
| **#1029**      | one decision per claim item, and a change record that says so once.                                                                          |
| **#1003**      | the import preview nonce is claimed before the apply, not spent after it.                                                                    |
| **#892**       | a card is revoked once, and a card the gateway killed stays killed.                                                                          |
| **#863**       | the cart's holds **move** to the order, and the move is the claim.                                                                           |
| **#829**       | a redemption **ledger**, claimed under the rulebook's row lock, released by a cancel or by the clock.                                        |
| **#842**       | the pre-check disappears rather than moving into a `catch`.                                                                                  |
| **#808**       | a per-admin advisory lock; a transaction makes one save atomic, not two serialisable.                                                        |

### #829 in more detail — it reverses a written decision

`D50.2` said there would be no `CouponRedemption` table, and the reasoning was sound: both caps
derived from PAID orders carrying the code, so detaching the code restored the entitlement **by
construction**. It had one hole on the other side of the same coin — **a count derived from a table
cannot be claimed.** The docblock is rewritten to say what is true now and why the earlier decision
changed; a decision reversed silently is one nobody can audit.

🔴 **The lock is the RULEBOOK, not the coupon.** A campaign-scoped cap spans every code on the
rulebook, so a coupon-row lock lets two different codes race past it — the same defect one level up,
invisible to any test that uses a single code.

🔴 **And the auto-cancel was already three-quarters built.** `guard.payment_unsettled` was defined in
M29 with the description _"what an auto-cancel of an unpaid order needs"_ and referenced by nothing;
`auto_after_minutes` was a column no row filled; `runDueAutoTransitions` swept an empty set. Four
pieces, none joined. It matters because a `HELD` claim spends a use the moment the order exists, so
an abandoned checkout would otherwise hold somebody's budget forever.

## Testing & verification

**Gate 10/10** on `TEST_WORKERS=4 npm run gate`: typecheck · lint · build · format:check · the four
`gen:*:check` · `spec:diff` · test. **1054 test files, 13 987 passed, 112 skipped, 0 failed** (18 min).

Three `_meta` registries added or extended; every guard in this branch was
**sabotage-verified** — broken, watched fail with a message naming the problem, restored with
`git checkout --`, and the tree asserted byte-identical afterwards.

Four guards did **not** go red when broken, and each produced a repair and a rule:

1. a `_meta` scan looked for field names the same commit had just renamed — it matched nothing and
   would have passed; only its non-vacuity clause failed;
2. a duplicate-edge guard asserted a property the schema already makes impossible;
3. two `#842` arms whose pre-check stays cannot be reached by any sequential test;
4. `#808`'s AC 3 could not tell a per-admin lock from a single global one;
5. and one that could never have gone red — a registry of off-census defects pinned each one by a
   **marker string taken from the broken code**, and a fix is normally an addition, so the marker
   survived the fix. #808's `deleteMany` appears exactly once before the repair and exactly once
   after.

🔴 **A glob the shell does not expand matches nothing and exits 0.** A partitioned run of
`test/contract test/performance "src/**/*.test.ts"` reported `Test Files 5 passed` with **78
co-located files never run** — bash does not expand `**` without `globstar`. What caught it was
adding the parts up (522 + 447 + 5 = 974) against `find` saying 1052.

🔴 **Reproductions use eight concurrent callers, not two.** Measured in this wave: two requests
produce one overlapping pair, and one scenario's own comment recorded _"passed 8 runs out of 8"_
while the identical shape elsewhere produced `[204, 500]`.

## Behaviour / compatibility

**Labelled `breaking-change`**, and the rows are in `docs/api-versioning.md` before the label — #909
is a response-value change (`pending` where `subscribed` used to come back) and #829 changes _when_ a
coupon use is spent. Neither has an oasdiff signature: no path, status, field or enum moved, and the
gate agrees — `spec:diff` on this branch prints _"No contract changes. No breaking changes."_ and
exits 0. That silence is the reason the rows are written by hand, not evidence that nothing broke.
**No client exists yet**, which is why these were free; the rows say so, because the exemption
expires the day one ships.

Three intentional changes, each stated at its site:

- **A `HELD` redemption counts against a cap.** Before, an unpaid order consumed nothing. The
  48-hour auto-cancel is what makes this safe, and ships in the same commit.
- **A deleted-and-recreated coupon code starts with a fresh budget.** The old count was by string,
  so a re-created code silently inherited every redemption ever made against the old one.
- **Every applied code on an order is claimed**, not just the first. A stacked promotion's codes
  2..n were previously uncapped.

**#808 AC 2 is not met and is not faked.** The endpoint is benchable again, but a bench record is a
measurement: `perf:bench` boots the app against a seeded dataset. Inferring `successRate: 1` from a
green concurrency test would file a number nobody took, among 39 records that were all measured.
`notBenchable` stays and says the run is owed.

## Migrations & ops

|                                                       |                                                                                                                                                                 |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `20260915100000_coupon_redemption_ledger`             | new table + enum, and a **backfill**: one `CONFIRMED` row per paid order carrying a live code, so nothing changes for a running campaign on the day this ships. |
| `20260915110000_redemption_effects_and_unpaid_expiry` | three idempotent `UPDATE`s: the confirm and release effects, and the clock plus `guard.payment_unsettled` on `cancel_unpaid`.                                   |

🔴 The backfill's join is `orders.coupon_code = coupons.code`, a **value** join: an order whose
coupon was deleted joins to nothing and gets no row. That is the behaviour change named above, and
it is the correct direction.

The second migration sets `auto_after_minutes` only where it is still `NULL`, so an owner who
already chose a window keeps it.

## Security 🔒

Money and entitlement throughout: a single-use coupon was redeemable as many times as a customer
could open tabs; an OTP code could be spent twice; a card could be revoked twice at the gateway.

`#842`'s repair also **narrows** a delete: `deleteCoupon` now carries `organizationId` in its
`where`, where the tenancy bound previously lived one statement earlier in a separate read. A
scenario asserts a delete aimed at another organisation's coupon removes nothing.

Filed, not fixed: **#1078 is `critical`** — the last-admin guard is a `COUNT` then a write, so two
concurrent demotions leave an instance with nobody who can undo it. Every other defect in this
family is recoverable by an operator; that one removes the operator.

## The wave's exit criterion, and where it was not met

The plan asked that the class `check-then-act` in `test/endpoint/_meta/claim-sites.test.ts` be
**empty** at close. It is not, and that is stated rather than worked around: **eighteen rows remain,
and every one names #1077–#1082 — the six issues this wave FILED**, not inherited. Emptying the class
means repairing six further issues inside a wave scoped to twelve.

What is asserted instead is the property the criterion was reaching for — _nothing this wave says it
fixed is still declared broken_ — in three clauses, sabotage-verified one at a time:

| clause                                                   | what it catches                                                |
| -------------------------------------------------------- | -------------------------------------------------------------- |
| no row in **either half** names one of the twelve closed | an issue closed while the registry still calls its site broken |
| the class is still non-empty, floor 15                   | a close-out that empties the registry instead of repairing it  |
| the remaining owners are **exactly** #1077–#1082         | a seventh owner absorbed silently instead of filed             |

## Reviewer guide

Start with **`docs/concurrency-contract.md`** — the four idioms and when each applies. Then
**`src/services/coupon/redemption.service.ts`**, which is the largest single decision here and
carries the reversal of `D50.2`. Then **`test/endpoint/_meta/claim-sites.test.ts`**, which is the
census of what is left.

The wave's own findings log is `docs/mr/wave3-races.md`; the instrument failures worth keeping are
appended to `docs/milestones/lane-contract.md`.

## Refs

Closes #882, #884, #1019, #1018, #909, #908, #1029, #1003, #892, #863, #829, #842. Refs #808.
Filed: #1077, #1078, #1079, #1080, #1081, #1082. Plan: `docs/milestones/wave3-races.md`.

## Checklist

- [x] All ACs met, or the gap stated (#808 AC 2)
- [x] Green gate
- [x] Docs + concurrency contract + lane contract updated
- [x] No AI trace
