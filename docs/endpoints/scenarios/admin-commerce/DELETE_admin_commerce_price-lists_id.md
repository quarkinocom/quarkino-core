---
id: DELETE /admin/commerce/price-lists/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/customer-groups.test.ts
dependsOn:
  - POST /admin/commerce/price-lists
settings: []
i18n: error messages only
notes: "Unlike a group, a price list DOES cascade — its `EntryPrice` rows go with it and the catalog falls back to the base price."
perf:
  notBenchable: "a delete with a cascade"
---

# DELETE /admin/commerce/price-lists/{id} — scenarios

- **Auth:** admin · **Permission:** `customer_groups.edit`
- **Depends on:** `POST /admin/commerce/price-lists`
- **Test:** `test/endpoint/admin/customer-groups.test.ts`

## Two deletes on one screen, and only one of them cascades

Deleting a **group** in use is a 409 that names its members and price lists. Deleting a **price
list** takes its `EntryPrice` rows with it, leaving the catalog on the base price. Both are right — a
segment is a thing customers belong to, a price list is a thing prices belong to — and they sit next
to each other in the same admin screen.

**But not without warning (F-150).** The cascade is deliberate and stays. What a group in use had and
a list did not was the warning: a list that still holds prices is refused with 409
`price_list.has_prices`, naming how many, and `?force=true` is the operator saying they have read
it. An empty list needs no `force`. The count is every price the cascade takes, in every
organisation, because a price list is the instance's; the forced delete records the count in the
audit entry.

That is the pair an operator will get wrong, so it is the pair the documents pin. The cascade itself
is covered by `test/integration/customer-groups.test.ts` ("deleting a price list takes its prices
with it, leaving the base price") and is referenced rather than rewritten; what is added here is the
endpoint contract around it.

## Scenarios

| #   | Class  | Scenario                                      | Expect                                                                                 |
| --- | ------ | --------------------------------------------- | -------------------------------------------------------------------------------------- |
| 1   | 204    | delete a list                                 | 204, and the row is gone                                                               |
| 1b  | 409 🔴 | a list holding two prices, then `?force=true` | 409 `price_list.has_prices` naming 2, both survive; then 204 and both gone (**F-150**) |
| 2   | 404    | an id that does not exist                     | 404                                                                                    |
| 3   | 403 🔴 | `users:manage`                                | 403, and the list survives                                                             |
| 4   | 401    | no cookie                                     | 401                                                                                    |

**Round 2 of #8.** The audit row has target type `price_list` and holds the list's `key`, so a search by what was deleted finds it (F-631).
