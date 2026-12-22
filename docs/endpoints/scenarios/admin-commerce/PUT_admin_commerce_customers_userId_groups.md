---
id: PUT /admin/commerce/customers/{userId}/groups
auth: admin
feature: "—"
test: test/endpoint/admin/customer-groups.test.ts
dependsOn:
  - POST /admin/commerce/groups
  - GET /admin/commerce/customers/{userId}/groups
settings: []
i18n: error messages only
notes: "One endpoint for both directions: `member: true` adds, `member: false` removes. Idempotent in both, and audited."
perf:
  notBenchable: "single upsert or delete"
---

# PUT /admin/commerce/customers/{userId}/groups — scenarios

- **Auth:** admin · **Permission:** `users.edit`
- **Depends on:** `POST /admin/commerce/groups`
- **Test:** `test/endpoint/admin/customer-groups.test.ts`

## What this endpoint really changes

It moves a person between price tiers. `test/integration/customer-groups.test.ts` already proves the
consequence end to end — assign, and the public catalog read changes `price.source` from `base` to
`price_list`; remove, and it changes back. That is the bundle's first acceptance criterion and it is
referenced rather than rewritten.

What is added here is the endpoint's own contract, and the two things the subject-matter file has no
reason to check: that both directions are **idempotent**, and that removing a membership nobody has
is a success rather than a 404. Both matter to a panel that retries.

## Scenarios

| #   | Class  | Scenario                           | Expect                             |
| --- | ------ | ---------------------------------- | ---------------------------------- |
| 1   | 200    | assign                             | 200, one membership row            |
| 2   | 200 🔴 | assign twice                       | still **one** row                  |
| 3   | 200    | remove                             | 200, no membership rows            |
| 4   | 200    | remove one that is not there       | 200 — not a 404                    |
| 5   | 404    | a group key that does not exist    | 404                                |
| 6   | 404    | a user who does not exist          | 404                                |
| 7   | 400    | `member` absent                    | 400 `REQUEST_VALIDATION`           |
| 8   | 403 🔴 | an admin holding `settings:manage` | 403, and **no membership written** |
| 9   | 401    | no cookie                          | 401                                |

## 🔴 On scenario 8

The row count is asserted as well as the status, because a 403 raised after the write would satisfy
the status and still have moved the customer's prices.

**Round 2 of #8.** A row records who holds the person (F-461, F-462). Adding by hand a person a membership put in the group makes the row the operator's own, and the membership's end no longer takes them out. Removing by hand while an active membership gives the group keeps the person (the row stays the membership's, and leaves with it); with no such membership the row is deleted.
