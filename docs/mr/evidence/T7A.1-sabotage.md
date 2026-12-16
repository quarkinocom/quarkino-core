# T7A.1 — sabotage, with the expected failures written down first

Both breaks were applied to a **committed** tree (`6716338b`), restored with
`git checkout --`, and each restore verified with `sha256sum -c`. Neither was chained to its restore:
the result was read before anything was put back.

## Sabotage 1 — remove the narrowing from a read that is correct today

`refund-resolution.service.ts:163` — drop `...attemptOrgWhere(filter.orgScope, filter.organizationId),`.
Chosen because it is **known-good code**: it is the reference implementation form 3 exists to
recognise, so the break tests the rule rather than the codebase.

**Predicted, before running:** exactly one assertion fails — _"every read of a parent-scoped model
narrows through its declared parent"_ — naming `listAttemptsNeedingDecision` and `[OrderRefundAttempt
via Order]`. The five corpus and derivation assertions stay green; if any of them moves instead, the
break arrived through a bystander and the guard is unproven.

**Measured, 3 runs of 3:**

```
Tests  1 failed | 10 passed (11)
× 🔒 every read of a parent-scoped model narrows through its declared parent
  src/services/order/refund-resolution.service.ts → listAttemptsNeedingDecision
    [OrderRefundAttempt inherits its organisation from Order, via order / orderId]
```

Exactly as predicted, and the failure arrived **through the assertion under test**. Re-run twice more
because a guard that fires once is trusted forever; identical each time.

## Sabotage 2 — my prediction was wrong, and the reason is worth more than the run

**Predicted:** flipping the corpus filter from `via !== null` to `via === null` would empty the corpus,
the offender rule would go green over nothing, and only the corpus assertions would fail.

**Measured: 8 failed, 3 passed** — including the offender rule.

The prediction was wrong about the mechanism. Flipping that filter does not produce an _empty_ corpus,
it substitutes a _different_ one: the 21 own-column models, for which `parentLink(model, null)` cannot
resolve and every read therefore classifies as unnarrowed. A real red, on the right file, for a reason
that had nothing to do with what was being tested. Had the plan said only _"confirm the corpus
assertions fail"_, this would have been logged as a pass.

## Sabotage 2b — the break that actually isolates the property

`PARENT_SCOPED` forced empty (`.filter((m) => m.via !== null && false)`), which is the defect #688
exists to make impossible: a guard whose corpus contains nothing.

**Measured, 2 runs of 2:**

```
Tests  5 failed | 6 passed (11)
× derives its corpus from the classification, and reaches BOTH kinds of scoping
× leaves no organisation-scoped model between the two rules
× reads the files it claims to, so a green cannot mean 'never looked'
× every recorded underivable link names an issue and is still underivable
× every declared exemption names a block that still exists

✓ 🔒 every read of a parent-scoped model narrows through its declared parent    ← PASSED
```

**The rule that looks like the guard went green while the guard measured nothing.** That is the
failure this whole issue is about, reproduced on demand, and the five assertions that caught it are
the reason the file has corpus assertions at all.

## The two failing sets are disjoint

|                                   | sabotage 1 | sabotage 2b   |
| --------------------------------- | ---------- | ------------- |
| the offender rule                 | 🔴 fails   | 🟢 **passes** |
| the corpus and ratchet assertions | 🟢 pass    | 🔴 5 fail     |

Neither break moves the other's tests. That is positive evidence that the two halves cover
**separately** rather than one standing in for the other — overlapping sets would have meant the
opposite.

## Restore

```
git checkout -- src/services/order/refund-resolution.service.ts
sha256sum -c  →  OK
git checkout -- test/endpoint/_meta/organization-scope-parent-reads.test.ts
sha256sum -c  →  OK
npx vitest run …organization-scope-parent-reads.test.ts  →  EXIT=0, 11 passed
```

---

## Sabotage 3 — the exemption key, added after review

The coordinator's review found the exemption key was `basename → block`, which is unique **by
accident**: there are 87 duplicate basenames under `src/` and **83 pairs of them share a top-level
function name** — `schedule.service.ts` shares six between `services/export` and `services/reports`,
and `ledger.ts` resolves three ways, one of which is already a key. Re-keyed to the repo-relative
path, with an assertion that refuses a bare one.

**Predicted:** exactly one assertion fails — _"keys every exemption by a PATH"_.

**Measured, 2 runs of 2, after re-keying `src/services/import/ledger.ts → importsThatTouched` back
to `ledger.ts → importsThatTouched`:**

```
Tests  3 failed | 9 passed (12)
× keys every exemption by a PATH, so one can never cover two files
× 🔒 every read of a parent-scoped model narrows through its declared parent
× every declared exemption names a block that still exists
```

**Wrong again, and this one is not a bystander failure.** A bad key is three defects at once: the
shape is wrong, the exemption stops covering the read it was written for (so that read becomes an
offender), and the key now names no live block (so the stale-entry ratchet fires). The three
assertions are describing one defect from three angles, which is what a ratchet pair is supposed to
do — unlike sabotage 2, where the extra failures came from an unrelated mechanism.

**Two sabotages, two wrong predictions, and the distinction between them is the useful part.**
Sabotage 2 failed extra tests because the break did something other than what I thought. Sabotage 3
failed extra tests because the guard is more coupled than I thought. Only the first is a reason to
distrust the run — and the only way to tell them apart was having written the prediction down.
