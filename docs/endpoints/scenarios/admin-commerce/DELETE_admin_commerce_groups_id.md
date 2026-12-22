---
id: DELETE /admin/commerce/groups/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/customer-groups.test.ts
dependsOn:
  - POST /admin/commerce/groups
settings: []
i18n: error messages only
notes: "Refuses with a 409 that NAMES the counts — members and price lists — so an operator can act on it. Never cascades."
perf:
  notBenchable: "a reference count and a delete"
---

# DELETE /admin/commerce/groups/{id} — scenarios

- **Auth:** admin · **Permission:** `customer_groups.edit`
- **Depends on:** `POST /admin/commerce/groups`
- **Test:** `test/endpoint/admin/customer-groups.test.ts`

## 🔴 AC3, and the half that matters afterwards

The bundle's third criterion is that deleting a group in use "reassigns or refuses per contract and
never leaves a customer pointing at a missing group". The contract is **refuse**: `deleteCustomerGroup`
counts members and price lists and throws a 409 carrying both numbers.

The refusal itself is covered by `test/integration/customer-groups.test.ts`. What is asserted here is
the second half, which a status check cannot see: after the refusal, the group is still there **and
the membership is still there**. A guard that refused after deleting the memberships would satisfy
the status assertion and violate the criterion exactly as written.

Sabotaging the guard's condition reddens this scenario and nothing else.

## Scenarios

| #   | Class  | Scenario                  | Expect                                                  |
| --- | ------ | ------------------------- | ------------------------------------------------------- |
| 1   | 204    | delete an unused group    | 204, and the row is gone                                |
| 2   | 409 🔴 | a group with a member     | 409, the group survives, **and so does the membership** |
| 3   | 409    | the default group         | 409 — a default is required                             |
| 4   | 404    | an id that does not exist | 404                                                     |
| 5   | 401    | no cookie                 | 401                                                     |

**Round 2 of #8.** A membership plan that gives the group refuses the delete as well (F-464): the 409 `customer_group.in_use` counts `plans` beside `members` and `priceLists`, and the plan keeps its group.
