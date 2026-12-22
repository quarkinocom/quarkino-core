---
id: PATCH /admin/commerce/price-lists/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/customer-groups.test.ts
dependsOn:
  - POST /admin/commerce/price-lists
settings: []
i18n: error messages only
notes: "The currency is immutable. The update schema omits it and is strict, so naming it is a 400 rather than a silent no-op."
perf:
  notBenchable: "single update by id"
---

# PATCH /admin/commerce/price-lists/{id} — scenarios

- **Auth:** admin · **Permission:** `customer_groups.edit`
- **Depends on:** `POST /admin/commerce/price-lists`
- **Test:** `test/endpoint/admin/customer-groups.test.ts`

## 🔴 The currency the handler would have ignored

`updatePriceListForAdmin` reads `name`, `groupId`, the window, `priority` and `isActive`. It never
reads `currencyCode`. So if the schema let that key through, a caller who sent it would get a 200
and a list still priced in the old currency — the silent-drop half of the question #932 asks about
this surface.

It does not get through: `updatePriceListBodySchema` is built from the shared props **without** the
currency and is `additionalProperties: false`, so the answer is a 400 naming the field. The create
schema does accept the key. The two bodies differ by exactly one property, which is why this is
pinned rather than assumed.

The scenario asserts the refusal **and** re-reads the row, because a 400 that had already written
would satisfy the status alone.

## Scenarios

| #   | Class  | Scenario                     | Expect                                          |
| --- | ------ | ---------------------------- | ----------------------------------------------- |
| 1   | 200    | edit `priority`              | 200, and the row reads back changed             |
| 2   | 400 🔴 | a body naming `currencyCode` | 400 naming it, and the row's currency unchanged |
| 3   | 404    | an id that does not exist    | 404                                             |
| 4   | 401    | no cookie                    | 401                                             |

**Round 2 of #8.** An edit naming a group that does not exist is a `404` `customer_group.not_found`, and a new start or end is checked against the stored other end, `422` `price_list.window_inverted` (F-469). The audit row has target type `price_list` (F-631).
