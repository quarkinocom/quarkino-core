---
id: GET /admin/tax/customers/{userId}/tax-profile
auth: admin
feature: "—"
test: test/endpoint/admin/customer-tax.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "Returns the VAT id UNMASKED to every caller who passes the guard. `describeCustomerTaxProfile`'s masking branch has no caller anywhere in src/."
perf:
  notBenchable: "single indexed read by user id"
---

# GET /admin/tax/customers/{userId}/tax-profile — scenarios

- **Auth:** admin · **Permission:** `users.view`
- **Test:** `test/endpoint/admin/customer-tax.test.ts`

## The number is masked for whoever may not vouch for it (#964)

`describeCustomerTaxProfile(profile, { reveal })` answers the VAT id in full to a holder of
`users.tax_confirm.create`, because vouching is a statement about the digits, and masked to anybody else
who may read the profile. It was in full for every reader.

The read asks `users.view`, which comes with `users:manage`; `orders:manage` does not reach it.

## Scenarios

| #   | Class  | Scenario                              | Expect                                                     |
| --- | ------ | ------------------------------------- | ---------------------------------------------------------- |
| 1   | 200    | a customer with a profile             | the stored profile, `vatIdConfirmed` reflecting the source |
| 2   | 200    | a customer with no profile            | an empty profile, not a 404                                |
| 3   | 200 🔴 | the VAT id in the body                | masked, unless the reader holds `users.tax_confirm.create` |
| 4   | 403 🔴 | an admin holding `orders:manage` only | **403** — the capability both docblocks name               |
| 5   | 200 🔴 | an admin holding `users:manage` only  | 200, the id masked                                         |
| 6   | 404    | a user id that does not exist         | 404                                                        |
| 7   | 404    | a soft-deleted user                   | 404, not the erased row                                    |
| 8   | 401    | no cookie                             | 401                                                        |
| 9   | 200    | no internal annotations in the body   | the shared `expectNoInternalAnnotations` check             |
