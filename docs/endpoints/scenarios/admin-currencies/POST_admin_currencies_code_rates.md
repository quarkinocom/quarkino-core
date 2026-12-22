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

**The second half is a bound that alerts and never blocks.** A threshold exists:
`exchange_rate_max_age_days` (default 7), read by `findStaleRatePairs` in
`rates/refresh.service.ts`, which lists the active currencies whose newest rate, or none, is older than
it, and by the ops alert `commerce.exchange_rate.stale` (opt-in via `commerce_exchange_rate_stale_alert`,
deduped per day, carrying the age in days). Until F-216 the alert read another key, which no setting
declares, so changing the panel's value moved nothing
(`test/integration/commerce-ops-alerts.test.ts`, "F-216"). What a stale rate does **not** do is stop
a conversion: `findLatestExchangeRate` applies no maximum age, so a rate from years ago is used exactly
as this morning's would be. That is a decision, not an oversight (#980): refusing to show a price is
worse than showing an old conversion of it. S5 therefore asserts the old rate **is** still used, and
the staleness itself is asserted where it lives, in `test/integration/exchange-rate-refresh.test.ts`
and `commerce-ops-alerts.test.ts`.

## 🔴 What a rate may be — F-149

The column is `Decimal(24,10)`: ten places, fourteen integer digits. `Number(rate) > 0` let `1e-20`
through, which the column stores as `0` and every conversion then multiplies by, and `1e20`, which
overflows it. A rate is now a plain positive decimal (`1.0856`, no exponent, no comma, no sign, no
spaces), non-zero once rounded to ten places, with at most fourteen digits before the point. It is
stored rounded as the column would round it. Scenario 9b posts the cases and the two edges that fit.

## One conversion contract, and a converted price carries the date of its rate (#980)

There used to be two conversion paths, and the one a reader found first, `convertForDisplay`, had no
production caller; it was deleted. The live path is `price.service` building `ctx.rate` for
`price-resolver`'s `convertOrKeep`, and its answer to "no rate?" is the amount in the **base**
currency marked `source: "base"` (S6), never a zero and never 1:1.

A converted price carries `rateUsedAt`, the `effectiveAt` of the observation it used, in the resolved
price and in the catalogue, cart, shipping and wallet DTOs (`price.schemas.ts`,
`catalog-view.ts`). An authored, price-list or base price is no approximation and has no age, so the
field is absent there. A conversion made with a two-year-old rate is therefore distinguishable from one
made this morning, and the buyer is also told `approximate: true` and a `transactionCurrency` stating
what will actually be charged. The endpoint that writes the rate is where `rateUsedAt` comes from: the
newest row in effect at the moment of the conversion.

## Scenarios

| #   | Class  | Scenario                                                                                                                                  | Expect                                                                                      |
| --- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| 1   | 201    | record a rate                                                                                                                             | 201, and one row for the pair                                                               |
| 2   | 201 🔴 | a second observation for the same pair                                                                                                    | **two** rows, both values intact — never an update                                          |
| 3   | 🔴     | two rates, written newest-first                                                                                                           | the newest **in effect** wins                                                               |
| 4   | 🔴     | a rate dated next year                                                                                                                    | not used yet                                                                                |
| 5   | 🔴     | a rate from years ago                                                                                                                     | still used — staleness alerts and never blocks; the price carries `rateUsedAt`              |
| 6   | 🔴     | no rate for the pair                                                                                                                      | `null` from the lookup; the price falls back to the base currency — never a zero, never 1:1 |
| 7   | 422    | a self-pair                                                                                                                               | 422                                                                                         |
| 8   | 404    | an unregistered target currency                                                                                                           | 404                                                                                         |
| 9   | 422    | a non-positive rate                                                                                                                       | 422                                                                                         |
| 9b  | 422 🔴 | `1e-20`, `0.00000000001`, `1e20`, fifteen integer digits, `1e3`, `1,5`, ` 1.1`, `-0`; then `0.0000000001` and `99999999999999.9999999999` | 422 naming `rate` for each, nothing stored; the two edges 201 and kept exactly (**F-149**)  |
| 10  | 422    | an unparseable `effectiveAt`                                                                                                              | 422                                                                                         |
| 11  | 401    | no cookie                                                                                                                                 | 401                                                                                         |
