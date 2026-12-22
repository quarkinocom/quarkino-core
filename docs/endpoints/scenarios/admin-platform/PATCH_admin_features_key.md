---
id: PATCH /admin/features/{key}
auth: admin
feature: n/a
test: test/endpoint/admin/features.test.ts
dependsOn:
  - GET /admin/features/
settings: []
i18n: n/a
notes: "🔴 A toggle scenario that returns to its starting state cannot tell a working cache bust from a broken one. Found by sabotage, in this file's own test; the midpoint assertion is the fix."
---

# PATCH /admin/features/{key} — one toggle

- **Auth:** admin (`features.config` ← `features:manage`) · **Feature:** none
- **Test:** `test/endpoint/admin/features.test.ts`

## Already covered elsewhere

M23 T23.3 proves the dependency and core guards. M23 T23.4 (`feature-gating.test.ts`) proves the
gating contract end to end — a disabled feature's route 404s and is restored on re-enable, a
disabled feature vanishes from every surface, and a core feature is never gated even with a stray
disable row. That is AC 1 and most of AC 2. Referenced.

## Three things a 200 does not prove

S1 asserts them separately: the row, the audit's `targetId` (a feature toggle recorded without
saying **which** feature is worthless), and that the flag cache was busted so the gate is live rather
than up to thirty seconds stale.

S2 adds the direction: both `feature.enabled` and `feature.disabled` are distinct actions, so unlike
the submission status audit (#907) a feature's history can be read backwards.

## 🔴 The scenario that passed for the wrong reason

S2 toggles off and then on. In its first form it asserted only the final state, and **it stayed green
with `bustFeatureStatesCache()` deleted**.

The reason is worth keeping: `setFeature` reads `getFeatureStates()` for its own guards, which
populates the cache with the **pre-write** state. A round trip that ends where it started therefore
expects exactly what a stale cache returns, and the two hypotheses — the bust works, the bust is gone
— produce identical output.

The fix is a midpoint: assert the feature is off **between** the two writes. With that line, removing
the bust reddens S1, S2 and the bulk setter's S1, all three as predicted.

This was found by sabotaging the source and watching which of my own scenarios failed to notice. It
is the same shape as the lane contract's _"a green that cannot tell two hypotheses apart"_, and the
comment in the test carries the measurement so the line is not deleted as redundant.

## AC 2's refusal, with the row count

S3b switches off `forms` while `cases` — which declares `dependsOn: ["forms"]` — is enabled. The
refusal is a 409 naming the dependent, and the scenario asserts no flag row was written: a partially
applied dependency break is the state that cannot be reasoned about afterwards.

That refusal is also why `newsletter` and not `forms` is this document's toggled feature. The first
draft used `forms` and got a 409; rather than working around it, the refusal became its own scenario.

## Scenarios

| #   | Class              | Expect                                                         |
| --- | ------------------ | -------------------------------------------------------------- |
| S1  | happy · round-trip | 200 — the row, the audit's target, and the live gate           |
| S2  | happy 🔴           | 200 — and back, with the midpoint that makes it discriminating |
| S3  | notfound           | 4xx — a key the registry does not declare, no row written      |
| S3b | conflict           | 409 — a feature an enabled feature depends on, no row written  |
| S4  | validation         | 400 — `enabled` must be a boolean                              |
| S5  | forbidden          | 403 — nothing written                                          |
| S6  | unauth             | 401 — nothing written                                          |

## Switches are serialised and read the rows, not the cache (F-318)

`test/endpoint/admin/features-switch.test.ts`. The check (a dependency on, no enabled dependent, the
two-factor policy) and the write run in one transaction under the advisory lock
`hashtext('features:toggle')`, on the stored rows as they are then; the cache, up to 30 s old, is
not consulted. Two operators can no longer both pass the check on the state each saw. The bulk
setter, and `restoreFeatureFlag`, take the same lock per key.
