---
id: GET /admin/payments/methods
auth: admin
feature: "—"
test: test/endpoint/admin/payments.test.ts
dependsOn:
  - POST /admin/payments/methods
settings: []
i18n: error messages only
notes: "One of the three surfaces AC1 names besides create — and the one nothing asserted before."
---

# GET /admin/payments/methods — scenarios

- **Auth:** admin · **Permission:** `payments.list`
- **Depends on:** `POST /admin/payments/methods`
- **Test:** `test/endpoint/admin/payments.test.ts`

## What it adds over the coverage next door

`payment-methods.test.ts` lists by online/offline and exercises trash and restore. What it does not
do is check the list response for credentials — AC1 names "list, detail and error responses alike"
and only create was asserted. The credential walk runs here too.

## Scenarios

| #   | Class  | Scenario                                                    | Expect                                                                                                |
| --- | ------ | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| 1   | 200    | list                                                        | the methods, with credential fields by name only                                                      |
| 2   | 200 🔴 | no credential reaches the list                              | asserted by the shared walk (see the create document)                                                 |
| 4   | 200    | a gateway method saved without its credential, then with it | `configured` false and `missingFields` naming it, then true and empty; the payer's list agrees (#172) |
| 5   | 200    | the providers                                               | `registrations` where the gateway's documentation says, null where it does not                        |
| 6   | 200    | `?trashed=true`                                             | only the trashed methods, and their number as `total`                                                 |
| 7   | 200    | the providers, again                                        | `supportsRefund` is true for `stripe` and `offline`, false for `zarinpal` and `saman`                 |
| 3   | 401    | no cookie                                                   | 401                                                                                                   |

## Whose it is (#222)

The ways to pay are the instance's, with the gateway's account behind them. An operator of one organisation of
several, holding the permission there, gets 403 `payment.methods_instance_only`. Test:
`test/endpoint/admin/payment-review.test.ts`.
