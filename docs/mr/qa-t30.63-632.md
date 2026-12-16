# T30.63 — Feature flags, the i18n workbench & bulk actions

Endpoint QA for lane L7's seventh bundle: three platform levers across eight routes — the feature
registry that gates whole modules, the translation workbench, and the bulk-action engine. Closes
#632.

Its own branch from `origin/main`, one closing reference, per #699.

---

## All three subsystems were already well tested

Four integration files carry most of the bundle's acceptance criteria. Each new test file lists what
it is referencing at the top rather than re-testing it:

- `test/integration/admin-bulk.test.ts` (M21 T21.5) — a whole batch, partial success, the 403, four
  400 classes, de-duplication, `dryRun`, the summary audit's existence, the suppressed per-order
  email, the action listing, the step-up wall.
- `test/integration/admin-features.test.ts` (M23 T23.3) — the catalogue, the 403 on every route, the
  dependency and core guards, the bulk setter's dependency ordering and per-key partial success.
- `test/integration/feature-gating.test.ts` (M23 T23.4) — **AC 1 and most of AC 2**: a disabled
  feature's route 404s and is restored, a disabled feature vanishes from every surface, a core
  feature is never gated.
- `test/integration/admin-i18n-ux.test.ts` (M28 T28.9) — **nearly all of AC 5**: fields with source
  and per-locale values, the atomic multi-field upsert, 404 on an unknown entityType and 422 on an
  unknown field, coverage, the per-entityType capability, option-value parity, the disabled-locale
  refusal.

So this bundle went looking in the gaps between them, and that is where all three findings are.

## Defects filed — two

| Issue | Priority | What                                                                                                                          |
| ----- | -------- | ----------------------------------------------------------------------------------------------------------------------------- |
| #947  | medium   | A bulk action records three counts and no ids, and the comment justifying that claims a per-record audit that does not exist. |
| #952  | low      | `PUT /admin/features/` — the bulk setter — is guarded by `features.list` while the single toggle uses `features.config`.      |

### #947 — the comparison is in the test, not just the issue

```ts
// One summary audit for the batch (each record was audited by its delegate).
```

That parenthesis is the justification for the row carrying no `targetId` and no ids. No bulk handler
calls `recordAudit`; all nine delegate to services; the services do not audit either. In this
codebase the per-record audit is written by the **controller**, and the bulk path does not go
through one.

The same state change, applied to three leads:

| path                                   | audit                                                                             |
| -------------------------------------- | --------------------------------------------------------------------------------- |
| `PATCH /admin/submissions/{id}/status` | `submission.status_change`, `targetId` = the submission                           |
| `POST /admin/bulk/submissions`, 2 ids  | `bulk.submissions.set_status`, `targetId: null`, `{processed, succeeded, failed}` |

Three leads closed; the log can attribute one. The **response** carries per-id outcomes, so the
information exists at the moment of the request and is simply not written down.

It is not uniform and the issue says so: `POST /admin/entries/{id}/publish` writes no audit at all
while its bulk equivalent writes the summary — for entries the bulk path audits _more_. The finding
is that nothing decides what an action records; each path inherited a different half.

### #952 — latent, and a one-word fix

The bulk setter can switch off every non-core module in one request, and names the read permission.
Both resolve to `features:manage` today so it is not exploitable; `catalog.ts` already declares
`config` as a distinct verb, and the day granular grants exist this route is under-protected
silently. Same shape as #934.

## 🔴 The finding that is about my own test

**A toggle scenario that returns to its starting state cannot tell a working cache bust from a
broken one.**

`PATCH /admin/features/{key}` S2 toggles a feature off and then on. In its first form it asserted
only the final state, and it **stayed green with `bustFeatureStatesCache()` deleted**. The reason:
`setFeature` reads `getFeatureStates()` for its own guards, which populates the cache with the
pre-write state — so a round trip that ends where it started expects exactly what a stale cache
returns.

The fix is a midpoint assertion between the two writes. With it, removing the bust reddens all three
scenarios that claim the gate is live, as predicted.

Found by sabotaging the source and watching which of my own scenarios failed to notice. It is the
lane contract's _"a green that cannot tell two hypotheses apart"_, and the comment in the test now
carries the measurement so the line is not later deleted as redundant.

## A second correction, in the other direction

`PUT /admin/i18n/translatable/...` S3 asserts that a request mixing a valid field with a
non-translatable one lands nothing. My first comment credited the **transaction** for that.

Measured: replacing `prisma.$transaction` with a plain `Promise.all` reddens nothing in the file. The
atomicity comes from **validate-before-write** — every field is checked before `upsertTranslations`
is called at all. The transaction is real defence against a mid-write database failure, and this
bundle does not cover it; exercising it needs an injected failure between two upserts, which is a
unit concern.

The comment now says which mechanism it proves and states the gap, because a comment that credits
the transaction for S3's pass is how the transaction gets deleted as unused.

## A note on AC 3's wording

> A bulk action is all-or-nothing … a payload with one invalid id does not half-apply.

The documented semantics are the opposite, deliberately: the route's own summary reads
_"partial-success, per-record results"_, and the M21 suite asserts exactly that. The criterion's own
escape clause is "per the documented semantics", so the scenarios assert partial success rather than
contradict the contract. The one place all-or-nothing does hold is the over-cap batch, and that is
asserted: a 251-id request is refused whole rather than truncated to 200 and half-applied.

## Read but not measured, and not filed

The bulk feature gate is decided by two different expressions — the run uses
`!(await isFeatureEnabled(f))`, the listing uses `states[f] !== false`. They disagree for an
_unregistered_ key: the listing would keep such an action and the run would refuse it. Reaching it
needs a bulk action naming a feature the registry does not declare, which is a code-level mistake and
not something an API caller can cause, so it is recorded in the scenario document rather than filed.
Both halves are asserted so the two predicates stay in step.

## Sabotage — seven, with two informative surprises

| #   | Sabotage                                             | Predicted            | Measured                                      |
| --- | ---------------------------------------------------- | -------------------- | --------------------------------------------- |
| 1   | apply the #947 **fix** — the summary carries the ids | bulk S1, S2          | as predicted                                  |
| 2   | the bulk run stops honouring its feature gate        | bulk S3              | as predicted                                  |
| 3   | the actions listing stops filtering by feature       | listing S1           | as predicted                                  |
| 4   | `setFeature` stops busting the cache                 | PATCH S1, S2; PUT S1 | **2 of 3** — see above; fixed, then all three |
| 5   | the single-record submission audit is renamed        | bulk S1              | as predicted                                  |
| 6   | the translation upsert stops updating in place       | i18n PUT S2          | as predicted                                  |
| 7   | the multi-field write stops being one transaction    | i18n PUT S3          | **nothing** — see above                       |

Sabotages 4 and 7 are the two that earned their cost. Each anchor was asserted unique; each restore
was `git checkout -- <explicit path>`.

## Verification

- `npm run typecheck` — clean, exit 0.
- `npx vitest run test/endpoint/admin` — **59 files, 930 passed, 0 skipped**.
- `npx vitest run test/endpoint/_meta/` — **21 files, 146 passed**.
- `perf: pending` — not benchmarked, per the round's split.

Nothing is skipped. Both filed defects are asserted as they behave today, so the repair reddens the
scenarios that document them.

**No product source was changed by this bundle.**
