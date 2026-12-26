---
id: POST /admin/payments/methods/{id}/restore
auth: admin
feature: "—"
test: test/endpoint/admin/payments.test.ts
dependsOn:
  - DELETE /admin/payments/methods/{id}
settings: []
i18n: error messages only
notes: "Clears `deletedAt`. The half worth testing is what it does NOT restore: the currency restriction must survive."
perf:
  notBenchable: "single update clearing deletedAt"
---

# POST /admin/payments/methods/{id}/restore — scenarios

- **Auth:** admin · **Permission:** `payment_methods.create`
- **Depends on:** `DELETE /admin/payments/methods/{id}`
- **Test:** `test/endpoint/admin/payments.test.ts`

## 🔴 AC4 has two halves and only one of them can fail quietly

> Restoring a soft-deleted payment method returns it to the public `GET /checkout/payment-methods`
> **for its currencies only**.

"It came back" is loud — a restore that did not work is noticed immediately, by the operator who
just clicked it. The second half is the quiet one: a restore that cleared `deletedAt` and lost the
currency restriction would satisfy the first half and hand the method to **every** buyer, including
ones whose basket it cannot actually take.

So the method is registered for EUR only, and the scenario reads the public endpoint for **both**
currencies after the restore. Asserting only the EUR read would pass against a restore that widened
the method to all of them.

The round trip crosses from the admin surface to the public one deliberately: the criterion is a
statement about what a **buyer** sees, and the only way to test a statement about the buyer is to ask
as the buyer.

## Scenarios

| #   | Class  | Scenario                             | Expect                                                          |
| --- | ------ | ------------------------------------ | --------------------------------------------------------------- |
| 1   | 200 🔴 | **AC4** — restore an EUR-only method | back on the public checkout for **EUR**, and absent for **USD** |
| 2   | 404    | an id that does not exist            | 404                                                             |
| 3   | 401    | no cookie                            | 401                                                             |

## Whose it is (#222)

The ways to pay are the instance's, with the gateway's account behind them. An operator of one organisation of
several, holding the permission there, gets 403 `payment.methods_instance_only`. Test:
`test/endpoint/admin/payment-review.test.ts`.
