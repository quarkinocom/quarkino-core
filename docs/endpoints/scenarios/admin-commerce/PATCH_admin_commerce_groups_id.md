---
id: PATCH /admin/commerce/groups/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/customer-groups.test.ts
dependsOn:
  - POST /admin/commerce/groups
settings: []
i18n: error messages only
notes: "The key is not editable — `updateCustomerGroupBodySchema` is built from the shared props without it and is `additionalProperties: false`, so naming it is a 400 rather than a silent drop."
perf:
  notBenchable: "single update by id"
---

# PATCH /admin/commerce/groups/{id} — scenarios

- **Auth:** admin · **Permission:** `customer_groups.edit`
- **Depends on:** `POST /admin/commerce/groups`
- **Test:** `test/endpoint/admin/customer-groups.test.ts`

## Two bodies that differ by one property

The create schema accepts `key`; the update schema is the same props **without** it. Both are
`additionalProperties: false`, so a PATCH naming the key is refused by name rather than accepted and
ignored. That is the right half of the question #932 asks about this surface — a write that names
something the handler will not act on should say so — and it is worth pinning precisely because the
two schemas are one spread apart.

## Scenarios

| #   | Class  | Scenario                  | Expect                                 |
| --- | ------ | ------------------------- | -------------------------------------- |
| 1   | 200    | edit a field              | 200, and the row reads back changed    |
| 2   | 409    | demote the only default   | 409 — a default is required            |
| 3   | 404    | an id that does not exist | 404                                    |
| 4   | 400 🔴 | a body naming `key`       | 400 naming it — never silently dropped |
| 5   | 401    | no cookie                 | 401                                    |

**Round 2 of #8.** Making a group the default is held by the same index (F-463): the loser of two such edits at once is a `409` `customer_group.default_conflict`.
