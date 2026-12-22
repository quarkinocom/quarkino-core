---
id: POST /admin/commerce/price-lists
auth: admin
feature: "—"
test: test/endpoint/admin/customer-groups.test.ts
dependsOn:
  - GET /admin/commerce/price-lists
settings: []
i18n: error messages only
notes: "Validates that the currency EXISTS AND IS ACTIVE. It does not look at exchange rates — see AC4 below."
perf:
  notBenchable: "single insert with a uniqueness check"
---

# POST /admin/commerce/price-lists — scenarios

- **Auth:** admin · **Permission:** `customer_groups.edit`
- **Depends on:** `GET /admin/commerce/price-lists`
- **Test:** `test/endpoint/admin/customer-groups.test.ts`
- **Named references (#932):** `test/endpoint/admin/named-reference-refusals.test.ts` — the 422-with-its-field rows, beside the 404 control

## 🔴 AC4 asks for a check that does not exist, and the criterion looks wrong rather than the code

The bundle's fourth acceptance criterion:

> A price list entry in a currency with no exchange rate is rejected at write time.

It is not. `createPriceListForAdmin` resolves against the **active** currency set and refuses an
unknown code — a `422` naming `currencyCode` since #859, a `404` before it. `ExchangeRate` is a separate model, and
nothing in this path — or anywhere under the price-list write — reads it. A price list in a currency
with zero rates in either direction is created with a **201**, and the scenario below records that.

The existing subject-matter file has "ignores a list for another currency". That is the **resolver**
declining to apply a list whose currency is not the one being priced — a different claim, at a
different layer, and true of a list that was accepted here.

And that resolver behaviour is why the criterion's premise looks wrong rather than the code's.
`price-resolver.ts` picks a price-list row only on an **exact** currency match:

```ts
:135   row.currencyCode === currencyCode && (row.priceListId ?? null) === priceListId
:219   pick(authored, ctx.currency.code, ctx.priceListId, …)
```

A list authored in X serves a request in X and nothing else. No conversion, so no rate.

**There is one conversion path that can involve a price-list row, and checking it is what settles
the argument rather than assuming it.** When an entry has no base price authored at all, the
resolver falls back:

```ts
:232   ctx.priceListId
         ? pick(authored, ctx.baseCurrency.code, ctx.priceListId, …)   // BASE currency
         : …
:236   return convertOrKeep(Money.of(baseAuthored.amountMinor, ctx.baseCurrency), …)
```

The row it converts is picked in `ctx.baseCurrency.code` — never in an arbitrary currency. So the
only price-list row ever converted is a **base-currency** one, and the base currency's rates are an
instance-wide concern, not a property of the list being written.

And that path is safe with no rate at all:

```ts
:281   if (sameCurrency || !ctx.rate) return { …, currency: ctx.baseCurrency, source: "base" };
```

It returns the amount **in the base currency and says so**, rather than converting at 1:1 and lying
about the denomination. A missing rate degrades by telling the truth.

So requiring a rate at write time would refuse a list that works, and would refuse it on a property
that is not the list's to satisfy.

So this is reported as an acceptance-criterion discrepancy rather than filed as a defect, and the
scenario asserts the 201 with a message saying what a change would mean:

```ts
expect(
  res.statusCode,
  "if this becomes 422, the write has grown the exchange-rate check AC4 describes",
).toBe(201);
```

The companion scenario is what stops that reading as "the write validates nothing": a **deactivated**
currency IS refused, with a 422 naming the field. The write has a currency gate. It is not the gate
AC4 names.

## Scenarios

| #   | Class  | Scenario                                   | Expect                                                     |
| --- | ------ | ------------------------------------------ | ---------------------------------------------------------- |
| 1   | 201    | create a list                              | 201, and the row carries the currency and priority         |
| 2   | 409    | a duplicate key                            | 409                                                        |
| 3   | 422    | a currency that does not exist             | 422 naming `currencyCode` (#859; was 404)                  |
| 4   | 404    | a `groupId` that does not exist            | 404                                                        |
| 5   | 422    | an inverted validity window                | 422                                                        |
| 6   | 400    | an undeclared property                     | 400                                                        |
| 7   | 201 🔴 | **AC4** — a currency with no exchange rate | **201** — the check the criterion describes does not exist |
| 8   | 422 🔴 | an INACTIVE currency                       | 422 naming `currencyCode` — the currency gate that exists  |
| 9   | 403 🔴 | `users:manage`                             | 403, and no row written                                    |
| 10  | 401    | no cookie                                  | 401                                                        |

**Round 2 of #8.** The audit row has target type `price_list` (F-631).
