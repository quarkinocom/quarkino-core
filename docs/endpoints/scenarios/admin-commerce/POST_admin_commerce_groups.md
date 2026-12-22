---
id: POST /admin/commerce/groups
auth: admin
feature: "—"
test: test/endpoint/admin/customer-groups.test.ts
dependsOn:
  - GET /admin/commerce/groups
settings: []
i18n: error messages only
notes: "Keys are normalised to lower case before the uniqueness check, so `WHOLESALE` collides with `wholesale` rather than creating a second segment."
perf:
  notBenchable: "single insert with a uniqueness check"
---

# POST /admin/commerce/groups — scenarios

- **Auth:** admin · **Permission:** `customer_groups.edit`
- **Test:** `test/endpoint/admin/customer-groups.test.ts`

## Exactly one default, and why it is counted rather than read

The service's own docblock puts this first: a storefront that resolves two default groups resolves
neither. Creating a group with `isDefault` demotes whichever group held it.

The scenario **counts** the defaults rather than asserting that the new group is one. Asserting the
new group's flag passes against an implementation that simply set a second flag and demoted nobody,
which is the failure this invariant exists to prevent. Sabotaging the demotion (narrowing its
`where` so it matches nothing) reddens the count and leaves every other scenario green.

## Scenarios

| #   | Class  | Scenario                          | Expect                                            |
| --- | ------ | --------------------------------- | ------------------------------------------------- |
| 1   | 201    | create a group                    | 201, and the row carries the flags that were sent |
| 2   | 409    | a duplicate key                   | 409                                               |
| 3   | 409 🔴 | the same key in upper case        | 409 — normalised, not a second segment            |
| 4   | 4xx    | a malformed key                   | refused                                           |
| 5   | 400    | no `name`                         | 400 `REQUEST_VALIDATION`                          |
| 6   | 400    | an undeclared property            | 400 — the body is strict                          |
| 7   | 201    | a Persian name                    | stored and returned unmangled                     |
| 8   | 200 🔴 | a second group claims the default | **one** default in the table afterwards           |
| 9   | 403 🔴 | `users:manage`                    | 403, and no row written                           |
| 10  | 401    | no cookie                         | 401                                               |

**Round 2 of #8.** A create is a plain create (F-463): of two creates of one key at the same moment the second is a `409` `customer_group.exists`, never an overwrite of the first. A database index holds at most one default group; the loser of two defaults at once is a `409` `customer_group.default_conflict`.
