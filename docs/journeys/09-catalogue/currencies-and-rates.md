# Currencies and rates

What money the instance knows, how it is written, which one it counts in, and what one is worth in another on a given
day. Every amount in the system is a whole number of a currency's smallest unit, so this small screen says what all
those numbers mean.

## Who, and what must be true first

- **Actors.** An operator with `currencies.list`, `.view`, `.create`, `.edit`. Recording a rate is `currencies.create`.
  `settings:manage` holds all of them. The system, every six hours.
- **Scope.** The kernel's: there even with commerce off, and one set for every organisation.
- **Settings.** `exchange_rate_provider` (`manual`, or `ecb`); `commerce_exchange_rate_stale_alert` and
  `commerce_exchange_rate_stale_days` (7 unless set) for the warning, neither declared and both made by hand.
- **Screen.** `currencies` under System ([screens](../../admin-panel/screens.md)).

## The map

```mermaid
flowchart TD
  N["POST /admin/currencies/"] --> A["Active"]
  A -->|"nothing depends on it"| I["Inactive: no price is shown in it"]
  I --> A
  A -->|"made the default"| D["Default: prices are counted in it"]
  D -->|"another is made the default"| A
  D -. "switch off or un-default: 409" .-> D
  R["Rates, appended, never edited"] --> C["Newest one in force at this moment"]
  E["Daily provider, every six hours"] --> R
  H["An operator"] --> R
  C --> P["A converted price, marked approximate"]
```

## Journeys

### J1. Teach the instance a currency

**Where they are.** System → Currencies.

1. `GET /admin/currencies/` → active and inactive, in their order, names in the reader's language; searched, sorted.
2. New → `POST /admin/currencies/` `{code: "SEK", name: "Swedish krona", symbol: "kr", minorUnit: 2,
symbolPosition: "AFTER", roundingMode: "HALF_UP"}` → `201`.
3. A rate, or it will show only prices typed in it (J3).

**Result.** It may be asked for in the shop, and be the currency of a list, a price, a wallet.

**If, and else.**

| What is different                        | The answer                            | What the person sees                               | What they can do next                         |
| ---------------------------------------- | ------------------------------------- | -------------------------------------------------- | --------------------------------------------- |
| three signs that are not letters         | `422` `code`, `currency.invalid_code` |                                                    | small letters are made capitals               |
| two or four letters; `minorUnit` of 9    | `400`                                 |                                                    |                                               |
| it exists, active or not; a second click | `409` `currency.already_exists`       |                                                    | switch that one on                            |
| the wrong `minorUnit`                    | `201`: nobody can know                | every amount wrong by ten or a hundred             | correct it **before** anything is priced (J2) |
| marked default                           | `201`; the old default is no longer   | a base price of 1000 is now 10.00 of another money | the screen must ask twice                     |
| default and not active                   | `201`                                 | "no default currency" for the whole instance       | J2, at once                                   |

**What else changes.** Audit `CurrencyCreate`. The currency cache is emptied.

**Order and time.** Two of one code at once: the second overwrites the first; both `201`. Two made default at once may
leave two, and the first in order is used.

**Can it be taken back.** There is no delete: switch it off.

### J2. Change how it is written, switch it off, or make it the one that counts

**Where they are.** One currency's form.

1. `GET /admin/currencies/{code}` → its fields.
2. Symbol, where it stands, separators, rounding, order, name → `PATCH /admin/currencies/{code}` → `200`.
3. Off → `{isActive: false}`; the default → `{isDefault: true}`.

**Result.** Every next price is written so. Nothing is converted: changing the default gives the same numbers another
meaning.

**If, and else.**

| What is different                                                                         | The answer                                                        | What the person sees                                                               | What they can do next                                         |
| ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| unknown code; not a code                                                                  | `404` `currency.not_found`; `422` `code`, `currency.invalid_code` |                                                                                    |                                                               |
| `code` in the body                                                                        | `400`                                                             |                                                                                    |                                                               |
| off, while it is the default, or orders, types, wallets, refunds or charges still need it | `409` `currency.in_use`, with `blockers`                          | "2 open refunds, the product type"                                                 | settle each: the words are the server's keys, and do not link |
| un-default the default                                                                    | `409` `currency.default_required`                                 |                                                                                    | make another the default                                      |
| `minorUnit`, once any amount is stored in it                                              | `409` `currency.minor_unit_locked`, with `blockers`               |                                                                                    | **dead end**, rightly                                         |
| an inactive one made the default                                                          | `200`                                                             | prices cannot be worked out: `404` `currency.no_default` where a default is needed | switch it on in the same save                                 |
| shoppers had chosen it                                                                    | their next call is `404` `currency.not_found`                     | a broken shop until they choose again                                              | [browsing](browsing-the-shop.md), point 10                    |
| two editors                                                                               | the last wins by field                                            |                                                                                    |                                                               |

**What else changes.** Audit `CurrencyUpdate`, with the two flags before and after and no other field. Cache emptied.
Frozen orders and documents keep theirs.

**Order and time.** The blockers are counted before the write: an order placed in that instant is in a currency just
switched off. A module that is switched off is counted too.

**Can it be taken back.** Yes, by the same call; the orders placed meanwhile keep what they were.

### J3. Say what it is worth

**Where they are.** The currency's Rates tab.

1. `GET /admin/currencies/{code}/rates?to=SEK` → newest first, by page, each with its source.
2. "One euro is 11.32 krona, from Monday" → `POST /admin/currencies/{code}/rates`
   `{toCode: "SEK", rate: "11.32", effectiveAt: "…"}` → `201`. Left out, it counts from now. The rate travels as text,
   so nothing is lost.
3. Or let it be fetched: `exchange_rate_provider` set to `ecb` (04-instance). Every six hours the default currency's
   rate to each active one is appended.

**Result.** Where a price is not typed in krona, the base price is shown converted, marked approximate, with the moment
of the rate and the currency that will really be charged.

**If, and else.**

| What is different                  | The answer                                           | What the person sees             | What they can do next                                                                             |
| ---------------------------------- | ---------------------------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------- |
| to itself                          | `422` `toCode`, `currency.rate_same_pair`            |                                  |                                                                                                   |
| nought, a minus, words             | `422` `rate`, `currency.invalid_rate`                |                                  |                                                                                                   |
| a comma for the point              | `422` `rate`, `currency.invalid_rate`                | a European keyboard              | the form turns it into a point                                                                    |
| a date that is none                | `422` `effectiveAt`, `currency.invalid_effective_at` |                                  |                                                                                                   |
| either currency unknown            | `404` `currency.not_found`                           |                                  | an inactive one is accepted                                                                       |
| a wrong figure                     | `201`                                                | wrong prices at once             | record the right one; with a later `effectiveAt`, or now                                          |
| a wrong figure dated in the future | `201`, and it cannot be removed                      | it comes into force on its day   | record the right one for the same moment, afterwards: of two at one moment the later written wins |
| only the other way round is known  | not used: 1 EUR = 11.32 SEK does not give SEK to EUR | base price shown                 | record both                                                                                       |
| a second click                     | two lines, the same                                  |                                  | harmless                                                                                          |
| no rate at all                     | the base price, in the base currency                 | another money than was asked for |                                                                                                   |
| the provider is down               | the old rates stay; a line in the log                |                                  | the warning of J3, if on                                                                          |
| the list, of an unknown currency   | `200`, empty                                         |                                  |                                                                                                   |

**What else changes.** Audit `ExchangeRateCreate`. Rates are not cached: the next price uses it. The warning
`commerce.exchange_rate.stale`, when on, is sent once a currency a day while the newest rate from the default is older
than the days set, or there is none.

**Order and time.** The newest `effectiveAt` that is not in the future is in force, not the newest written: a correction
dated last week changes nothing if there is a later one. A fetch at noon overtakes what an operator typed at eleven.
Orders keep the figure they were placed with.

**Can it be taken back.** No line is edited or removed. A newer one takes its place.

## Seen as a product

1. **Found:** [src/services/currency/currency-admin.service.ts:120-166] an inactive currency may be made the default,
   and one may be created default and inactive: the default is looked for among the active ones only
   [src/services/currency/currency.service.ts:80-87], and the instance has none.
2. **Found:** [src/services/currency/rates/refresh.service.ts:99] `findStaleRatePairs`, the only reader of the declared
   setting `exchange_rate_max_age_days` [src/services/settings/setting-specs.ts:400], has no caller. The alert reads
   another, undeclared one, `commerce_exchange_rate_stale_days`
   [src/services/commerce/ops-alerts.service.ts:72]. The number an operator can set changes nothing.
3. **Found:** [src/services/currency/currency-admin.service.ts:192-206] the rate is checked as a number and stored as
   text in twenty-four digits with ten after the point: one smaller than that passes and is stored as nought, so prices
   become nought; one too large, or with a space around it, is likely `500`. _Unverified_ by a run.
4. **Found:** [src/repositories/currency/currency.repository.ts:91-105] the create is an upsert: the loser of a race
   overwrites.
5. **Found:** the [scenario document of the rates](../../endpoints/scenarios/admin-currencies/POST_admin_currencies_code_rates.md) says that no staleness threshold exists and that a converted price
   carries no date of its rate; both exist now [src/services/catalog/price-resolver.ts:347].
6. **Found:** [src/controllers/currency/admin-currency.controller.ts:74-79] an edit of the symbol, rounding or minor
   unit leaves an audit row that says nothing changed.
7. Making another currency the default re-labels every base price and converts none. It is the most dangerous switch
   here, and has no confirmation, no permission of its own and no step-up.
8. A fetched rate silently overtakes a typed one, as the source is not a rank.
9. Works well: history never rewritten; text for rates; blockers named, switched-off modules included.
10. To decide: should a shopper's forgotten currency be a `404`; should the inverse of a rate be used.

## Operations told here

| Operation                             | Journey | Scenario document                                                                          |
| ------------------------------------- | ------- | ------------------------------------------------------------------------------------------ |
| `GET /admin/currencies/`              | J1      | [scenario](../../endpoints/scenarios/admin-currencies/GET_admin_currencies.md)             |
| `POST /admin/currencies/`             | J1      | [scenario](../../endpoints/scenarios/admin-currencies/POST_admin_currencies.md)            |
| `GET /admin/currencies/{code}`        | J2      | [scenario](../../endpoints/scenarios/admin-currencies/GET_admin_currencies_code.md)        |
| `PATCH /admin/currencies/{code}`      | J2      | [scenario](../../endpoints/scenarios/admin-currencies/PATCH_admin_currencies_code.md)      |
| `GET /admin/currencies/{code}/rates`  | J3      | [scenario](../../endpoints/scenarios/admin-currencies/GET_admin_currencies_code_rates.md)  |
| `POST /admin/currencies/{code}/rates` | J3      | [scenario](../../endpoints/scenarios/admin-currencies/POST_admin_currencies_code_rates.md) |
