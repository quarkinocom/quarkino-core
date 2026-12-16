# fix/check-then-act-remainder — the fifteen check-then-act rows the registry still owned

## Summary

`claim-sites.test.ts` (W3.3) declared fifteen writes as `check-then-act` — a value read, a decision
made from what was read, and a write that cannot refuse. All fifteen were owned by five issues wave 3
**filed rather than inherited**, and the wave's own exit criterion asked for the class to be empty.
This branch empties it, by repairing all five rather than by reclassifying anything.

The order is the owner's, by how open the window is and what is behind it: **#1080** (a card checked
`ACTIVE`, then a **gateway call**, then a write — the widest window in the codebase, on money),
**#1079** (a workflow's effects run before the state is written), **#1081** (a download-once link and
a build-once job), **#1077** (wallet holds), **#1082** (eight state starts).

From → to, in one sentence: every one of them now writes its precondition into the `WHERE` and decides
on `count === 0`, per idiom **A** or **D** of `docs/concurrency-contract.md`.

## Scope

Seven commits, one per issue plus two close-outs.

| Commit                  | Issue                                | Sites |
| ----------------------- | ------------------------------------ | ----- |
| `2da3f107`              | #1080 payment mandates               | 1     |
| `3721fcf2`              | #1079 order and claim workflow moves | 2     |
| `85936a55`              | #1081 data export build and collect  | 2     |
| `6fb10140`              | #1077 wallet hold release and settle | 2     |
| `3ecedb94`              | #1082 eight state starts             | 8     |
| `3b13192c`              | the registry close-out               | —     |
| `6ed9eb03` / `3bc9d3d8` | lane contract · api-versioning       | —     |

The issues repaired are #1077, #1079, #1080, #1081 and #1082; the closing refs are in **Refs**
below, one per line — #699 measured this instance dropping the tail of a comma list.

## Key changes

**#1080 — `chargeMandate`.** The card is claimed `ACTIVE` before the gateway is called, and the
decline path writes `UNUSABLE` through a **second** conditional write, so a decline arriving after a
revocation cannot put the card back into a state its holder had cancelled. A lost claim takes idiom D:
read back, and answer `NotFound` or `BadRequest` from what is actually there.

**#1079 — `transitionOrder` and `transitionClaim`.** The claim is taken **before the effects**, not
after: `updateMany({ where: { id, stateKey: fromState.key } })`, and `moved.count === 0` throws
`order.state_moved` / `claim.state_moved`. Ordering is half the repair — a conditional write after the
effects still runs them twice. The final update carries `patch` only; the state is no longer in it.

**#1081 — data export.** `runDataExport` claims `PENDING → BUILDING`, which needed a fourth
`DataExportStatus` (migration `20260916100000_data_export_building_state`) because the claim needs
somewhere to put the row; `describe()` maps it to `"PENDING"` so nothing observable changed, and
`requestDataExport`'s dedupe widened to `status: { in: ["PENDING","BUILDING"] }`. `collectDataExport`
claims `collectedAt` **above** the storage fetch, so a loser does not pull one person's entire account
out of storage in order to be told it may not have it.

**#1077 — wallet holds.** `releaseHoldInTx` and `settleHoldInTx` both read the hold's status _before_
`lockWallet`, so the check inside the lock used a value from outside it. Both now claim
`status: "ACTIVE"` in the `WHERE` and read back. The second DEBIT in `settleHoldInTx` was being stopped
by the ledger's `hold-settle:<id>` idempotency key and not by the status check — the guard that looked
like the guard was not the one holding.

**#1082 — eight state starts**, one shape: claim the state you are leaving.
`runTranslationJob`, `checkOneRun`, `requestDocumentRender` (a `FAILED` render revived once),
`completeStocktake`, `holdItem`, `moveItem`, `revokeInvitation`, `subscription.transition`.

## Two findings, both measured

**🔴 A repair that KEEPS its pre-check cannot be verified by a sequential test.** `revokeInvitation`
first _moved_ its preconditions into the `WHERE` and left the reads in front. The sabotage that removes
`acceptedAt` from that `WHERE` then fired **nothing** — the pre-check answered every sequential case,
so the claim under it was never reached, and a scenario that looked like a guard for it was testing the
read. The pre-checks are **deleted**, not moved; only the organisation-bound read stays, because the
`404` is a question about the address. After that, the sabotage fires.

**🔴 A registry cannot see the idiom it recommends.** The census matched `.update(` and `.delete(`.
Every repair here writes through `updateMany` — the idiom the registry's own reason column tells you to
use — so dropping the condition from a repaired `updateMany` left the whole file **green**, while the
close-out commit claimed in as many words that it would go red. This is structural rather than a typo:
a census filters a vocabulary, and a repair's purpose is to move code out of that vocabulary. The
pattern now includes `updateMany|deleteMany`, which adds **zero** rows today — there is no block in
`src/` with a read-and-branch and a `Many` write whose `where` is identity-only. A widening that adds
rows is a new population and belongs in an issue; one that adds none is a blind spot closing.
Written up as `4a-unoctogies` in the lane contract.

## The registry, after

Ten of the fifteen rows are **deleted** — their sites left the census, because a `WHERE` that can
refuse is no longer identity-only. Deleting them is what arms the registry: the site returns to
`no site is undeclared`, and both a weakened `updateMany` and a full revert to `update` now turn it red.

Five rows **stay** and are reclassified `conditional`: they are second writes to the same model in the
same block, keyed to the row the claim above them already won, and identity-only on purpose —
re-stating the precondition would refuse the winner's own follow-up write.

The pair that held the old clause (a floor on the class size, plus `FILED_BY_THIS_WAVE`) is removed as
the file's own note instructed, and replaced by `REPAIRED_IN_PLACE`: W3.16 still catches a row flipped
**back** to `check-then-act`, but nothing caught a row that went **away**, which is indistinguishable
from a repair. #1081 is deliberately absent from that list — both its sites left the census, so a row
for it could only ever be deleted.

The census floor drops 30 → 24 (measured 27), once, with the rule for touching it again written beside
it: lower it only alongside repairs you can name, and never as the fix for a red run you have not
explained.

## Testing & verification

Five new integration files, one per issue, each driving the real concurrency rather than asserting the
shape: `mandate-charge-claim.test.ts` (3), `transition-claim.test.ts` (4), `data-export-claim.test.ts`
(3), `wallet-hold-claim.test.ts` (4), `state-start-claims.test.ts` (4).

Sabotage-verified, per issue and then on the registry itself. Every case fires on the clause it was
written against; the two that did not are the findings above, and both fire after the corrections.

**The gate was run twice, and the first run failed.** It is recorded rather than quietly re-run,
because both failures were things the per-file checks I ran while writing could not see:

- `format:check` — four i18n lines over the print width. `prettier --write <the files I named>` is
  not `prettier --check .`, and only the second is the gate.
- `role-lookups.test.ts` — its five role-assigning sites are pinned by `file:line`, and #1082's
  comment block in `revokeInvitation` pushed `acceptInvitation`'s membership upsert from 351 to 371.
  Re-pinned only after checking it was the SAME site: lines 365-376 are byte-identical to 345-356 at
  the branch point. 🔴 A pinned member keyed on a line number is not stable under edits elsewhere in
  its file, and the resulting failure is indistinguishable from the one the registry exists to catch.
  Filed as **#1084** — re-keying it is a change to another registry and needs its own sabotage.

Second run: **the gate passed — 10 of 10 commands.** 1 063 files, **14 017 passed**, 112 skipped,
0 failed (from 13 999 on `main`).

## Behavior / compatibility

Five rows in `docs/api-versioning.md`. In every case the status and the message key were **already**
documented for the sequential case; what changed is that the refusal also happens when two callers act
at the same moment. None is listed as a break — the `200` a loser used to receive was the defect, not a
promise. `BUILDING` is internal and maps to `"PENDING"`. `spec:diff` reports no contract change.

Seven of #1082's eight sites have no HTTP surface at all (workers, jobs, and two functions with no
caller in `src/` yet), and the row says so, so the entry is already there the day a route reaches one.

## Migrations & ops

`prisma/migrations/20260916100000_data_export_building_state/migration.sql` — one `ALTER TYPE`, adding
`BUILDING` to `data_export_status`. Additive, no backfill, no downtime step. Nothing else.

## Security 🔒

Two of the five are directly security-relevant. #1081 is the download-once property of a personal-data
export, which was a property of the timing rather than of the code — two concurrent `GET`s both
received one person's complete account. #1080 is a payment mandate whose revocation could be
overwritten by a decline that raced it, re-enabling a card its holder had cancelled. #1077 is money in
the ledger. All three are repaired by a write that refuses rather than by a check that hopes.

## Reviewer guide

Start at `src/services/order/workflow/transition.service.ts` — the claim-before-effects ordering is the
part that is not obvious from the shape. Then `test/endpoint/_meta/claim-sites.test.ts`, for what the
registry asserts now and why the two clauses changed. `src/services/organization/invitation.service.ts`
is the smallest illustration of why a pre-check had to be deleted rather than moved.

## Refs

Closes #1077
Closes #1079
Closes #1080
Closes #1081
Closes #1082

Follows !276 (wave 3), !277 (#1083), !278 (#1078), !279 (meta-rule cost).

## Checklist

- [x] All ACs met / DoD passed
- [x] Green gate on the second run — **10 of 10**, 14 017 passed / 112 skipped / 0 failed:
      typecheck · lint · build · format · four generator checks · `spec:diff` (**No contract changes.
      No breaking changes.**) · full suite
- [x] Docs + OpenAPI + memory updated
- [x] No AI trace
