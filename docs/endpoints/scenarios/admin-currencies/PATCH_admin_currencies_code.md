---
id: PATCH /admin/currencies/{code}
auth: admin
feature: "—"
test: test/endpoint/admin/currencies-and-sale-rules.test.ts
dependsOn:
  - POST /admin/currencies/
settings: []
i18n: error messages only
notes: "There is no DELETE route — a currency is deactivated, never destroyed. Deactivation busts the cached registry, which is the half of AC3 nothing else reaches."
perf:
  notBenchable: "single update by primary key"
---

# PATCH /admin/currencies/{code} — scenarios

- **Auth:** admin · **Permission:** `currencies.edit`
- **Depends on:** `POST /admin/currencies/`
- **Test:** `test/endpoint/admin/currencies-and-sale-rules.test.ts`

## 🔴 AC3, and the scenario that was vacuous until it was not

> Disabling a currency removes it from `GET /config/` and from catalog pricing without breaking
> orders already placed in it.

`admin-currencies.test.ts` already covers the public `GET /config/` half ("omits a deactivated
currency") and the refusals that keep the other clause true — a currency the money still depends on,
and the default currency, cannot be deactivated at all.

The uncovered half is **catalog pricing**, which reads a different surface: the registry
`getCurrencyConfig` caches and `editCurrency` busts.

The first draft of this scenario deactivated the currency and then read the config, and it passed —
**for the wrong reason**. Nothing had read the config before the deactivation, so there was no cache
entry to go stale, and the assertion would have passed against an implementation that never busted
anything. It now reads the config first, asserts the currency is in the cached registry, deactivates,
and reads again. Removing the `bustCurrencyCache()` call then reddens it; against the first draft it
did not.

That is the same family as the report cache and the rate-limit counter: **state that outlives the
thing you think resets it**, and the question that finds it is not "what does `resetDatabase`
truncate" but "what did this test read that is not in Postgres".

## Scenarios

| #   | Class  | Scenario                                           | Expect                                                   |
| --- | ------ | -------------------------------------------------- | -------------------------------------------------------- |
| 1   | 200    | edit a field                                       | 200, and the row reads back changed                      |
| 2   | 400    | a body naming `code`                               | 400 — the code is not editable                           |
| 3   | 200 🔴 | **AC3** — deactivate, with the registry cache warm | the pricing registry no longer offers it                 |
| 4   | 409    | deactivate the default                             | 409                                                      |
| 4b  | 409    | 🔴 two made the default at the same moment (#348)  | one 200, one 409 `currency.default_changed`; one default |
| 5   | 404    | an unregistered code                               | 404                                                      |
| 6   | 401    | no cookie                                          | 401                                                      |
