# Currencies and rates

What money the instance knows, how it is written, which one it counts in, and what one is worth in another on a given
day. Every amount in the system is a whole number of a currency's smallest unit, so this small screen says what all
those numbers mean.

## Who, and what must be true first

- **Adding or changing a currency or a rate is only for an operator who speaks for the instance (#222):** acting in its own organisation, or holding the permission for every one. Anyone else is 403 `organization.instance_only`; reading stays open.
- **Actors.** An operator with `currencies.list`, `.view`, `.create`, `.edit`. Recording a rate is `currencies.create`.
  `settings:manage` holds all of them. The system, every six hours.
- **Scope.** The kernel's: there even with commerce off, and one set for every organisation.
- **Settings.** `exchange_rate_provider` (`manual`, or `ecb`); `commerce_exchange_rate_stale_alert` (off unless set)
  switches the warning on, and `exchange_rate_max_age_days` (7 unless set) says how old a rate may be before it is
  stale. All three are declared settings the panel offers.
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

| What is different                                                  | The answer                                                       | What the person sees                               | What they can do next                         |
| ------------------------------------------------------------------ | ---------------------------------------------------------------- | -------------------------------------------------- | --------------------------------------------- |
| three signs that are not letters                                   | `422` `code`, `currency.invalid_code`                            |                                                    | small letters are made capitals               |
| two or four letters; `minorUnit` of 9                              | `400`                                                            |                                                    |                                               |
| it exists, active or not; a second click; the loser of two at once | `409` `currency.already_exists`; the existing row is not touched |                                                    | switch that one on                            |
| the wrong `minorUnit`                                              | `201`: nobody can know                                           | every amount wrong by ten or a hundred             | correct it **before** anything is priced (J2) |
| marked default                                                     | `201`; the old default is no longer                              | a base price of 1000 is now 10.00 of another money | the screen must ask twice                     |
| default and `isActive: false`                                      | `422` `isDefault`, `currency.default_must_be_active`             |                                                    | create it active, or not as the default       |

**What else changes.** Audit `currency.create`, with `minorUnit` and `isDefault`. The currency cache is emptied.

**Order and time.** Two of one code at once: the first is `201`, the second `409` `currency.already_exists`, and the
first one's row stands. Two made the default at once: one stands, and the other is `409` `currency.default_changed`
with nothing written (#348, the index `currencies_one_default`).

**Can it be taken back.** There is no delete: switch it off.

### J2. Change how it is written, switch it off, or make it the one that counts

**Where they are.** One currency's form.

1. `GET /admin/currencies/{code}` → its fields.
2. Symbol, where it stands, separators, rounding, order, name → `PATCH /admin/currencies/{code}` → `200`.
3. Off → `{isActive: false}`; the default → `{isDefault: true}`.

**Result.** Every next price is written so. Nothing is converted: changing the default gives the same numbers another
meaning.

**If, and else.**

| What is different                                                                         | The answer                                                        | What the person sees                  | What they can do next                                                                               |
| ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------- | --------------------------------------------------------------------------------------------------- |
| unknown code; not a code                                                                  | `404` `currency.not_found`; `422` `code`, `currency.invalid_code` |                                       |                                                                                                     |
| `code` in the body                                                                        | `400`                                                             |                                       |                                                                                                     |
| off, while it is the default, or orders, types, wallets, refunds or charges still need it | `409` `currency.in_use`, with `details.uses`: `[{ use, count }]`  | "2 open refunds, the product type"    | settle each: the message says each use in the reader's language; `use` is the key a screen links by |
| un-default the default                                                                    | `409` `currency.default_required`                                 |                                       | make another the default                                                                            |
| `minorUnit`, once any amount is stored in it                                              | `409` `currency.minor_unit_locked`, with `blockers`               |                                       | **dead end**, rightly                                                                               |
| an inactive one made the default, without `isActive: true` in the same save               | `422` `isDefault`, `currency.default_must_be_active`              |                                       | switch it on in the same save                                                                       |
| shoppers had chosen it                                                                    | their next call is `404` `currency.not_found`                     | a broken shop until they choose again | [browsing](browsing-the-shop.md), point 11                                                          |
| two editors                                                                               | the last wins by field                                            |                                       |                                                                                                     |

**What else changes.** Audit `currency.update`, with `isActive` and `isDefault` as `{from, to}`, and every other
field the edit changed (name, symbol, minor unit, position, separators, rounding, order) as `{from, to}`. Cache
emptied.
Frozen orders and documents keep theirs.

**Order and time.** The blockers are counted before the write: an order placed in that instant is in a currency just
switched off. A module that is switched off is counted too.

**Can it be taken back.** Yes, by the same call; the orders placed meanwhile keep what they were.

### J3. Say what it is worth

**Where they are.** The currency's Rates tab.

1. `GET /admin/currencies/{code}/rates?to=SEK` → newest first, by page, each with its source.
2. "One euro is 11.32 krona, from Monday" → `POST /admin/currencies/{code}/rates`
   `{toCode: "SEK", rate: "11.32", effectiveAt: "…"}` → `201`. Left out, it counts from now. The rate travels as text,
   so nothing is lost; it is stored rounded to ten places, as the column holds it.
3. Or let it be fetched: `exchange_rate_provider` set to `ecb` (04-instance). Every six hours the default currency's
   rate to each active one is appended.

**Result.** Where a price is not typed in krona, the base price is shown converted, marked approximate, with the moment
of the rate and the currency that will really be charged.

**If, and else.**

| What is different                                                                                                                | The answer                                           | What the person sees             | What they can do next                                                                             |
| -------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------- |
| to itself                                                                                                                        | `422` `toCode`, `currency.rate_same_pair`            |                                  |                                                                                                   |
| nought, a minus, words, an exponent such as `1e-20`, nought once rounded to ten places, fourteen or more digits before the point | `422` `rate`, `currency.invalid_rate`                |                                  |                                                                                                   |
| a comma for the point                                                                                                            | `422` `rate`, `currency.invalid_rate`                | a European keyboard              | the form turns it into a point                                                                    |
| a date that is none                                                                                                              | `422` `effectiveAt`, `currency.invalid_effective_at` |                                  |                                                                                                   |
| either currency unknown                                                                                                          | `404` `currency.not_found`                           |                                  | an inactive one is accepted                                                                       |
| a wrong figure                                                                                                                   | `201`                                                | wrong prices at once             | record the right one; with a later `effectiveAt`, or now                                          |
| a wrong figure dated in the future                                                                                               | `201`, and it cannot be removed                      | it comes into force on its day   | record the right one for the same moment, afterwards: of two at one moment the later written wins |
| only the other way round is known                                                                                                | not used: 1 EUR = 11.32 SEK does not give SEK to EUR | base price shown                 | record both                                                                                       |
| a second click                                                                                                                   | two lines, the same                                  |                                  | harmless                                                                                          |
| no rate at all                                                                                                                   | the base price, in the base currency                 | another money than was asked for |                                                                                                   |
| the provider is down                                                                                                             | the old rates stay; a line in the log                |                                  | the warning of J3, if on                                                                          |
| the list, of an unknown currency                                                                                                 | `200`, empty                                         |                                  |                                                                                                   |

**What else changes.** Audit `exchange_rate.create`, with the rate and its moment. Rates are not cached: the next price uses it. The warning
`commerce.exchange_rate.stale`, when `commerce_exchange_rate_stale_alert` is on, is sent once a currency a day while the
newest rate from the default is older than `exchange_rate_max_age_days`, or there is none. A stale rate is still used.

**Order and time.** The newest `effectiveAt` that is not in the future is in force, not the newest written: a correction
dated last week changes nothing if there is a later one. A fetch at noon overtakes what an operator typed at eleven.
Orders keep the figure they were placed with.

**Can it be taken back.** No line is edited or removed. A newer one takes its place.

## Seen as a product

1. **Fixed (F-459):** the default must be active: a create or an edit that makes an inactive currency the default is
   `422` with `isDefault: currency.default_must_be_active` (`assertDefaultIsActive` in
   `src/services/currency/currency-admin.service.ts`).
2. **Fixed (F-216):** `rateMaxAgeDays` in `src/services/currency/rates/refresh.service.ts` reads the declared
   `exchange_rate_max_age_days`, and the ops alert (`src/services/commerce/ops-alerts.service.ts`) uses it, so the
   setting moves the alert.
3. **Fixed (F-149):** `storableRate` in `src/services/currency/currency-admin.service.ts` accepts only a plain
   positive decimal that is non-zero at ten places and under fourteen integer digits, and `createRateForAdmin` refuses
   the rest.
4. **Fixed (F-460):** the create is a plain insert: a code that exists, also for the loser of a race, is `409`
   `currency.already_exists` and overwrites nothing (`insertCurrency` in
   `src/repositories/currency/currency.repository.ts`, `createCurrencyForAdmin`).
5. **Fixed (F-628):** the [scenario document of the rates](../../endpoints/scenarios/admin-currencies/POST_admin_currencies_code_rates.md)
   now tells the staleness threshold `exchange_rate_max_age_days` and the `rateUsedAt` a converted price carries.
6. **Fixed (F-629):** the audit row `currency.update` carries `{from, to}` for every field the edit changed
   (`changedFields` in `src/controllers/currency/admin-currency.controller.ts`).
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
