---
id: GET /admin/commerce/customers/{userId}/groups
auth: admin
feature: "—"
test: test/endpoint/admin/customer-groups.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "The OTHER capability. Guarded by `users.edit`, not `customer_groups.edit` — a person's segment is a customer-record fact, and `settings:manage` is refused here."
perf:
  notBenchable: "single indexed read by user id"
---

# GET /admin/commerce/customers/{userId}/groups — scenarios

- **Auth:** admin · **Permission:** `users.edit`
- **Test:** `test/endpoint/admin/customer-groups.test.ts`

## The half of the split that makes it a split

Eight routes in this file are `customer_groups.edit`; these two are `users.edit`. A test that only
asserted "`users:manage` cannot edit a group" would leave the split half-proved — an implementation
that guarded everything with `customer_groups.edit` satisfies it. So the refusal asserted here is
the mirror: **`settings:manage` cannot read a person's segments.**

Sabotaging the second `requirePermission` to `customer_groups.edit` reddens this scenario and the
matching one on the PUT, and nothing else in the file.

## Empty is not missing

A customer in no group reads back `groups: []` with a 200. The 404 is reserved for a user who does
not exist, which is what makes the two distinguishable — an endpoint that 404'd for "no memberships"
would make "this customer is ungrouped" indistinguishable from "this customer is gone".

## Scenarios

| #   | Class  | Scenario                                                    | Expect                                                                                                    |
| --- | ------ | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| 1   | 200    | a customer in no group                                      | `groups: []`, not a 404                                                                                   |
| 2   | 200    | after an assignment                                         | the group's key                                                                                           |
| 6   | 200    | in no group; then assigned; then put in the default by hand | `effective` is the default with `implicit: true`; the assigned one; the default, `implicit: false` (#222) |
| 3   | 404    | a user who does not exist                                   | 404                                                                                                       |
| 4   | 403 🔴 | an admin holding `settings:manage`                          | 403 — configuring the shop is not administering people                                                    |
| 5   | 401    | no cookie                                                   | 401                                                                                                       |
