---
id: POST /admin/currencies/{code}/rates
auth: admin
feature: "—"
test: test/endpoint/admin/currencies-and-sale-rules.test.ts
dependsOn:
  - POST /admin/currencies/
settings: []
i18n: error messages only
notes: "Append-only and effective-dated. A 'new rate' is a new row with a later `effectiveAt`, never an update — which is what keeps an old order's conversion reproducible."
perf:
  notBenchable: "single insert"
---

# POST /admin/currencies/{code}/rates — scenarios

- **Auth:** admin · **Permission:** `currencies.create`
- **Depends on:** `POST /admin/currencies/`
- **Test:** `test/endpoint/admin/currencies-and-sale-rules.test.ts`

## 🔴 AC4, and the half of it that has no mechanism

> A rate write is effective-dated and the newest rate wins; conversions fall back to the documented
> behaviour when the newest rate is stale.

The first half is real and testable. `findLatestExchangeRate(from, to, at)` takes the newest row with
`effectiveAt <= at`, ordered by `effectiveAt` then `createdAt`. So:

- the newest rate **already in effect** wins — not the newest row written;
- a **future-dated** rate is scheduled, not in force;
- writing the same pair twice appends a second **row**.

The scenarios write the observations **out of date order** deliberately. "Newest wins" read as "the
last one written" passes against a fixture inserted in order and fails the first time an operator
backfills a correction, which is exactly when the answer matters.

**The second half has nothing to test.** No staleness threshold exists anywhere: no maximum age, no
"stale" flag, no fallback triggered by age. A rate from years ago is used exactly as this morning's
would be. The scenario records that with a message saying what a change would mean, rather than
asserting a guard that is not there.

What does exist is the ops **alert** for an old rate (opt-in, `commerce_exchange_rate_stale_alert`).
Its threshold is the declared setting `exchange_rate_max_age_days`, the one the settings panel
offers ("Warn when a rate is older than (days)"). Until F-216 the alert read another key, which no
setting declares, so changing the panel's value moved nothing
(`test/integration/commerce-ops-alerts.test.ts`, "F-216").

## 🔴 What a rate may be — F-149

The column is `Decimal(24,10)`: ten places, fourteen integer digits. `Number(rate) > 0` let `1e-20`
through, which the column stores as `0` and every conversion then multiplies by, and `1e20`, which
overflows it. A rate is now a plain positive decimal (`1.0856`, no exponent, no comma, no sign, no
spaces), non-zero once rounded to ten places, with at most fourteen digits before the point. It is
stored rounded as the column would round it. Scenario 9b posts the cases and the two edges that fit.

## 🔴 Two conversion paths, two contracts, and the documented one is the dead one

A reader asking "what happens when there is no rate?" finds `convertForDisplay` first, because it
says so:

> Returns `null` when no rate exists for the pair: the caller then shows the transaction currency
> only. A missing rate must never become a zero or a guess.

and it carries `rateUsedAt` "so a stale conversion is explainable". **It has no production caller.**

The live path is `price.service` building `ctx.rate` and `price-resolver`'s `convertOrKeep`, which
with no rate returns the amount in the **base** currency marked `source: "base"`. Both are honest.
They are not the same contract, and the live one carries no `rateUsedAt` — so a conversion made with
a two-year-old rate is indistinguishable from one made this morning. What protects the buyer there
is `approximate: true` and a `transactionCurrency` stating what will actually be charged.

## Scenarios

| #   | Class  | Scenario                                                                                                                                  | Expect                                                                                     |
| --- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| 1   | 201    | record a rate                                                                                                                             | 201, and one row for the pair                                                              |
| 2   | 201 🔴 | a second observation for the same pair                                                                                                    | **two** rows, both values intact — never an update                                         |
| 3   | 🔴     | two rates, written newest-first                                                                                                           | the newest **in effect** wins                                                              |
| 4   | 🔴     | a rate dated next year                                                                                                                    | not used yet                                                                               |
| 5   | 🔴     | a rate from years ago                                                                                                                     | still used — no staleness bound exists                                                     |
| 6   | 🔴     | no rate for the pair                                                                                                                      | `null` — never a zero, never 1:1                                                           |
| 7   | 422    | a self-pair                                                                                                                               | 422                                                                                        |
| 8   | 404    | an unregistered target currency                                                                                                           | 404                                                                                        |
| 9   | 422    | a non-positive rate                                                                                                                       | 422                                                                                        |
| 9b  | 422 🔴 | `1e-20`, `0.00000000001`, `1e20`, fifteen integer digits, `1e3`, `1,5`, ` 1.1`, `-0`; then `0.0000000001` and `99999999999999.9999999999` | 422 naming `rate` for each, nothing stored; the two edges 201 and kept exactly (**F-149**) |
| 10  | 422    | an unparseable `effectiveAt`                                                                                                              | 422                                                                                        |
| 11  | 401    | no cookie                                                                                                                                 | 401                                                                                        |
