---
id: GET /admin/commerce/price-lists
auth: admin
feature: "—"
test: test/endpoint/admin/customer-groups.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "Filterable by `groupId` and `currencyCode`; the currency filter is bounded to exactly three characters, so `EURO` is a 400 rather than an empty list."
---

# GET /admin/commerce/price-lists — scenarios

- **Auth:** admin · **Permission:** `customer_groups.edit`
- **Test:** `test/endpoint/admin/customer-groups.test.ts`

## A filter that refuses beats a filter that finds nothing

`currencyCode` is `minLength: 3, maxLength: 3`. So a caller who writes `EURO` gets a 400 naming the
parameter rather than an empty list — which is the difference between "you asked wrongly" and "there
are none", and the two are indistinguishable to a panel that only reads the array.

Worth a scenario because the empty-list answer is also correct for a _valid_ currency nobody has a
list in, and the pair is what tells them apart.

## Scenarios

| #   | Class  | Scenario                               | Expect                                     |
| --- | ------ | -------------------------------------- | ------------------------------------------ |
| 1   | 200    | list                                   | the rows, with pagination meta             |
| 2   | 200    | `currencyCode=USD` with only EUR lists | `[]` — a valid filter that matches nothing |
| 3   | 400 🔴 | `currencyCode=EURO`                    | 400 — not an empty list                    |
| 4   | 401    | no cookie                              | 401                                        |
