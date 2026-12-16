## Summary

Wave 5 — **B · Money**. Eighteen issues across payments, memberships, the wallet, tax, currency and
metered spend, plus one census task that carries no issue of its own. The shape of the wave is that
most of these are not "this line is wrong": they are surfaces whose **contract could not express the
answer** — a settlement that could not name who caused it, a preview that could not be told about the
buyer, a confirm step with nothing to confirm against, a revoked card the renewal loop still asked.

From: money surfaces that report plausible numbers and cannot be checked against the engine that
produces them. To: each of them answers with the engine's own answer, or refuses.

## Scope

**Nineteen tasks, eighteen issues** — W5.8 carries none by design (it is the census #1059 asked for,
and the thing that made W5.9 and W5.10 answerable). Breakdown, every delegated decision with the
option that lost, and the issue→commit map: `docs/milestones/wave5-money.md` (§9.1–§9.20).

21 commits on `wave5/money`, base `a14c06f7`. One commit per issue, each carrying its own `Closes`
line in the body — 18 `Closes`, 18 issues, checked by diffing the refs rather than counting them.

Closes #889 · #1020 · #883 · #896 · #855 · #943 · #963 · #1059 · #854 · #904 · #987 · #890 · #891 ·
#1043 · #736 · #953 · #980 · #967

## Key changes

| Area              | Before → after                                                                                                                                                              |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Memberships**   | Two endpoints answered **500 on every success** (the schema described the payload, the service returned an envelope) → 200, with `autoRenew` on all three reads             |
| **Memberships**   | A revoked mandate stayed on its subscriptions and could be re-armed → forgotten everywhere, and `setAutoRenew` refuses to arm a non-ACTIVE card                             |
| **Memberships**   | A card could only be added out of band → a purchase can store the card that renews it (`setup_future_usage`, a SetupIntent path, `replaceMandate`)                          |
| **Memberships**   | The public plan list served the operator's projection → a `PublicPlanView` and a real public route                                                                          |
| **Payments**      | `driveOrderToPaid` attributed every settlement to `system` → a fourth actor kind, `operator`, and a pre-flight so a 403 cannot leave a CONFIRMED receipt on an unpaid order |
| **Payments**      | `supportsRefund` did not exist; `supportsCurrency` was read by nothing → the flag, its caller on the order desk, and a rule that makes the next unread flag a failing test  |
| **Wallet**        | The history's `total` counted different rows than it returned; a balance could disagree with its ledger in silence → both published where the operands are                  |
| **Tax**           | `GET /admin/tax/resolve` reported a rate the engine would not charge → it runs `resolveTaxContext`, the same function checkout calls                                        |
| **Currency**      | Two documented conversion contracts, the dead one found first; every DTO dropped the rate's date → one contract, and `price.rateUsedAt` on ten public reads                 |
| **Metered spend** | A bulk translation's confirm step could not fail → optional quoted figures, 409 when they no longer hold, and the run records which kind of confirm it was                  |
| **Sale rules**    | Seven bounds a reader takes out that no writer can set → a writer, and a `_meta` census that derives BOTH populations                                                       |

### Four registries, and what each stops

- `exchange-rate-readers` — every site converting money at a stored rate, with what it does with the
  observation. The issue reported two; there are **eight**.
- `provider-capability-flags` — every `supports*` on the payment port is read outside the adapters,
  **and** every `providerSupports*` helper has a caller. A helper nobody calls leaves the flag as
  unread as no helper at all.
- `transition-actor-sites` — all eleven `system`/`operator` construction sites, so an automatic
  transition cannot quietly go back to being nobody's.
- `sale-rule-keys` (W5.8) — a key a reader takes out is a key some writer can set, both directions.

## Testing & verification

**Gate: 9 of 10. 14 236 tests passing, 98 skipped, 1081 files.** typecheck · lint · build ·
format:check · gen:inventory:check · gen:bundles:check · gen:collection:check · gen:index:check ·
test — all green.

`spec:diff` exits 1, as intended: **32 breaking rows, all from W5.1** (#889), where the two
membership endpoints' properties moved one level down into the envelope they always returned.
Nothing was removed. Verified additive-otherwise with
`npm run spec:diff -- --base origin/main --allow-breaking`. The `breaking-change` label applies,
and `docs/api-versioning.md` carries the row — written before the label, per the 2026-09-07 rule.

Every task was sabotage-verified: the repair removed, the guard watched to fail, restored, re-run.
Several first attempts did not survive that and were rewritten — see the findings below.

## Behavior / compatibility

Breaking: the 32 W5.1 rows above, and they are the repair. Everything else is additive — three
optional query parameters and six response properties on the tax preview, `price.rateUsedAt` on ten
public reads, two optional request properties plus a documented 409 on the bulk-translate start, two
response properties on its run.

Two **semantic** changes a schema diff cannot see, both written up in `docs/api-versioning.md`:
`GET /admin/tax/resolve` now reports the engine's rate and zone (which differ from the old answer for
a zero-rated inclusive sale and for a `tax_behavior: NONE` type), and `convertForDisplay` was deleted
— never routed, no production caller.

## Migrations & ops

One: `20260917120000_bulk_translate_quoted_figures` — two nullable INTEGER columns on
`bulk_translation_runs`. **No backfill, deliberately:** inventing a quote nobody gave would make the
unconfirmed runs indistinguishable from the confirmed ones, which is the state being repaired.

Plus the wave's earlier migrations as listed in the milestone doc. No env vars, no config changes,
no one-off scripts.

## Security 🔒

- **Attribution.** Settling a payment now names the person who caused it, and the `operator` actor
  enforces `requiredCapability` while skipping `allowAdmin` — an automatic move a named person
  caused, not a hand-picked one. `assertMayDriveOrderToPaid` runs the same `permitted()` before the
  receipt is written, so a refusal cannot leave a CONFIRMED transaction against an unpaid order.
- **Credentials.** A revoked mandate is removed from every subscription and cannot be re-armed; the
  Stripe adapter refuses a payment method whose `setupFutureUsage` is null rather than storing an
  unchargeable token.
- **PII.** The tax preview's `buyer` is the snapshot's own masked projection, so a VAT id cannot
  reach the response through an oversight in a controller — asserted by looking for the id in the
  whole body, not by asserting the mask.
- **Spend.** This instance has no hard spend ceiling **by design**; the bulk-translation confirm step
  is now able to refuse, which is the visibility control that decision implies.
- **A shadowing outage.** `/membership` was an unreserved top-level segment — a short link on that
  key would have taken the public pricing page off the air.

## Reviewer guide

Start here:

1. `docs/milestones/wave5-money.md` §9 — twenty decisions, each with the option that lost. If you
   read one section, read §9.12 (the `operator` actor) and §9.17 (calling the engine rather than
   agreeing with it).
2. `src/services/order/workflow/types.ts` — the actor vocabulary the payments half turns on.
3. `src/controllers/commerce/admin-tax.controller.ts` and
   `src/services/commerce/tax/tax-context.service.ts` — `ratesAddress`, which is the wave's recurring
   move: publish the operand rather than copy the predicate.

## 🔴 Findings no issue reported

1. **An assertion that re-derives the predicate is not a measurement.** W5.15's first AC4 counted
   `membershipPlan.count({ where: { active, visibility } })` against the response length — the
   predicate written twice. A post-filter sabotage passed all eight scenarios. Replaced with a spy on
   `findMany` asserting the query's own result.
2. **A fake standing in for a real adapter hides the adapter's own guard.** Deleting
   `if (method.setupFutureUsage === null) return null` from the Stripe provider left **thirty** tests
   green: every mandate test drives a fake provider. The single real-gateway guard had no test at all.
3. **A census beats a per-issue fix, three times.** `driveOrderToPaid` had four callers and the widest
   hole (bulk advance) was named by no issue; `findLatestExchangeRate` has eight call sites where the
   issue reported two; `resolveTaxContext` was the entry point the tax issue never mentioned.
4. **Two fail-closed registries had blind spots, found by using them.** A doc comment containing a
   colon hid a schema from the pagination rule (a real list response was already hidden that way), and
   `functionBlocks` — shared by three registries — could not see a nested `function` declaration.
5. **The full gate catches what a task's own file cannot.** Both of the last two findings came from
   the wave's final `npm run gate`: the `/membership` reservation and an unbounded request input.
   `_meta` reads the source tree; `_conformance` reads the **built application**. A task that adds a
   route owes both.
6. **Filed rather than fixed:** `shipping.service.ts::buildConverter` drops the rate observation —
   the same defect as #980 in a surface no issue named — and returns `approximate: true` for both its
   converted and its could-not-convert branch. Filed as #1087; its registry row says so.

## Refs

Closes #889 · #1020 · #883 · #896 · #855 · #943 · #963 · #1059 · #854 · #904 · #987 · #890 · #891 ·
#1043 · #736 · #953 · #980 · #967. Opened: #1087.
Milestone: `docs/milestones/wave5-money.md`. Versioning: `docs/api-versioning.md`.

## Checklist

- [x] All ACs met / DoD passed
- [x] Gate 9/10 — `spec:diff` red on the 32 intended breaking rows, label applied, row written first
- [x] Docs + OpenAPI + scenario docs updated; every artefact regenerated, never hand-edited
- [x] No AI trace
