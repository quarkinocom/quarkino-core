---
id: DELETE /admin/payments/methods/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/payments.test.ts
dependsOn:
  - POST /admin/payments/methods
settings: []
i18n: error messages only
notes: "A SOFT delete answering 200, not 204 — it returns the updated record. The neighbouring `DELETE /admin/commerce/price-lists/{id}` is a hard delete answering 204."
perf:
  notBenchable: "single update setting deletedAt"
---

# DELETE /admin/payments/methods/{id} — scenarios

- **Auth:** admin · **Permission:** `payments.destroy`
- **Depends on:** `POST /admin/payments/methods`
- **Test:** `test/endpoint/admin/payments.test.ts`

## 🔴 200, and the reason that is worth pinning rather than accommodating

The scenario was written expecting **204** and the endpoint answers **200**. That is defensible — a
soft delete has an updated record to return, and returning it saves the panel a round trip. But the
same admin also has `DELETE /admin/commerce/price-lists/{id}`, which is a **hard** delete answering
**204**.

Two deletes in one admin, one reversible and one not, and the **status code is the only place a
client can tell them apart** without reading the documentation. A client that treats every `DELETE`
as 204 breaks on one of them; a client that treats every `DELETE` as reversible breaks on the other.

Both documents say so, from their own side.

## Scenarios

| #   | Class  | Scenario                  | Expect                                                              |
| --- | ------ | ------------------------- | ------------------------------------------------------------------- |
| 1   | 200 🔴 | delete a method           | **200**, `deletedAt` set, and the public checkout stops offering it |
| 2   | 404    | an id that does not exist | 404                                                                 |
| 3   | 401    | no cookie                 | 401                                                                 |

## Whose it is (#222)

The ways to pay are the instance's, with the gateway's account behind them. An operator of one organisation of
several, holding the permission there, gets 403 `payment.methods_instance_only`. Test:
`test/endpoint/admin/payment-review.test.ts`.
