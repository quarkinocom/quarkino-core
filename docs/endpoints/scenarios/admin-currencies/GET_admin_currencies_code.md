---
id: GET /admin/currencies/{code}
auth: admin
feature: "—"
test: test/endpoint/admin/currencies-and-sale-rules.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "Returns the currency UNWRAPPED. Every neighbouring single-record read in this admin wraps in a named key; this one does not."
perf:
  notBenchable: "single primary-key read"
---

# GET /admin/currencies/{code} — scenarios

- **Auth:** admin · **Permission:** `currencies.view`
- **Test:** `test/endpoint/admin/currencies-and-sale-rules.test.ts`

## 🔴 The odd shape, found by writing the test against the house style

The list wraps in `currencies`. The rest of this admin wraps a single record in a named key —
`{ group }`, `{ priceList }`, `{ profile }`, `{ currency }` would be the pattern. This route returns
the object itself, so a client written to the house style reads `.currency` and gets `undefined`.

That is exactly how the assertion failed on its first run, which is the reason it is pinned rather
than quietly corrected: the next person to write a client will make the same assumption.

Not filed as a defect — it is a response shape, changing it is a breaking change, and the scenario's
job is to make the shape explicit rather than to argue for a different one.

## Scenarios

| #   | Class  | Scenario             | Expect                                                     |
| --- | ------ | -------------------- | ---------------------------------------------------------- |
| 1   | 200 🔴 | read one             | the currency object itself, with **no** `currency` wrapper |
| 2   | 200    | a lower-case code    | 200 — the code is normalised                               |
| 3   | 404    | an unregistered code | 404                                                        |
| 4   | 401    | no cookie            | 401                                                        |
