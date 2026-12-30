---
id: GET /admin/payments/transactions/{id}/receipt
auth: admin
feature: "—"
test: test/endpoint/payments/queue.test.ts
dependsOn:
  - POST /me/payments/{id}/receipt
settings: []
i18n: n/a
notes: "🔴 A receipt is a private file with a person's bank details on it. It is read by the operator who may review THAT payment, and by nobody else; there is no other route to it."
perf:
  notBenchable: "streams a file from object storage"
---

# GET /admin/payments/transactions/{id}/receipt — scenarios

- **Auth:** admin · **Permission:** `payments:review`, or the payment's kind's own (an order's is
  `orders.create`)
- **Test:** `test/endpoint/payments/queue.test.ts`

The receipt is stored `PRIVATE` (M81 T81.8 AC6), so no public URL answers for it. This route streams
it as a download to the operator whose desk the payment is at, with the same per-payment decision as
confirm and reject.

| #   | Given / When                                                         | Then                                                                 | Class              |
| --- | -------------------------------------------------------------------- | -------------------------------------------------------------------- | ------------------ |
| S1  | 🔴 AC6: a holder of `payments:review`, a claimed payment with a file | 200, the bytes, `content-disposition: attachment`                    | happy              |
| S2  | 🔴 an operator without the right; an anonymous caller                | 403; 401                                                             | forbidden + unauth |
| S3  | a payment with no uploaded receipt; an unknown id                    | 404                                                                  | notfound           |
| S4  | 🔴 the audit row cannot be written                                   | 503 `payments.receipt_not_recorded`, no byte; the next read opens it | failure            |

**Not applicable:** `list`, `locale`, `round-trip` (a read), `feature-gate` (the operator's ledger
is there whether or not the payer-facing routes are switched on).

## Whose it is (#222)

A payment of another organisation, or of none (a wallet's top-up) for an operator of one organisation, is 404
`payment.transaction_not_found`, as an id that never was is, and nothing is written. Tests:
`test/endpoint/admin/payment-review.test.ts` and `test/endpoint/_meta/other-organisation-walk.test.ts`.
