---
id: POST /admin/currencies/
auth: admin
feature: "—"
test: test/endpoint/admin/currencies-and-sale-rules.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "A currency is added with rows alone — no migration and no deploy. The minor unit locks once money exists in that currency."
perf:
  notBenchable: "single insert"
---

# POST /admin/currencies/ — scenarios

- **Auth:** admin · **Permission:** `currencies.create`
- **Test:** `test/endpoint/admin/currencies-and-sale-rules.test.ts`

## Already covered next door

`test/integration/admin-currencies.test.ts` holds the registry's own invariants: adding one with
rows alone, a zero-decimal currency, the malformed code and minor unit, the duplicate, moving the
default without ever leaving two, refusing to leave none, and locking the minor unit once money
exists in that currency. None of that is repeated here.

What this document covers is the endpoint's contract around them — the status classes and the strict
body — so the bundle's inventory row is complete without a second test of a rule that already has
one.

## Scenarios

| #   | Class | Scenario               | Expect                                           |
| --- | ----- | ---------------------- | ------------------------------------------------ |
| 1   | 201   | add a currency         | 201, and the row carries the name and minor unit |
| 2   | 409   | a duplicate code       | 409                                              |
| 3   | 400   | a four-letter code     | 400 `REQUEST_VALIDATION`                         |
| 4   | 400   | an undeclared property | 400 — the body is strict                         |
| 5   | 401   | no cookie              | 401                                              |
