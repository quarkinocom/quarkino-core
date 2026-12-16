---
id: POST /me/payments/{id}/cancel
auth: user
feature: payments
test: test/endpoint/payments/pay.test.ts
dependsOn:
  - POST /me/payments/
settings: []
i18n: error messages only
notes: "Withdrawing an attempt, not the record: the record is still owed and can be paid again. The kind is told it closed, in the same transaction as the status."
perf:
  notBenchable: "a settle: one conditional write and the kind's own"
---

# POST /me/payments/{id}/cancel — scenarios

- **Auth:** user · **Feature:** `payments`
- **Test:** `test/endpoint/payments/pay.test.ts`

| #   | Given / When                                 | Then                                                        | Class               |
| --- | -------------------------------------------- | ----------------------------------------------------------- | ------------------- |
| S1  | a `PENDING` payment; then again              | `CANCELLED`; the kind told once; the repeat changes nothing | happy + idempotency |
| S2  | a `CLAIMED` payment                          | `CANCELLED` too: a claim is not money                       | happy               |
| S3  | a settled payment                            | 409 `payments.not_cancellable`; stays settled               | conflict            |
| S4  | 🔴 AC9: another person's payment; no session | 404, untouched; 401                                         | ownership + unauth  |
| S5  | the `payments` feature off                   | 404; nothing cancelled                                      | feature-gate        |

**Not applicable:** `forbidden` (S4), `list`, `locale`, `validation` (no body).

## A cancellation withdraws the attempt, not the money (review P2)

Cancelling tells the kind the attempt closed and sends the gateway nothing: a page that is still
open in another tab can still be paid. If it is, the gateway's confirmation for the attempt's amount
confirms the `CANCELLED` attempt and what it was for is told
(`test/integration/payment-settle-late.test.ts`, `test/endpoint/wallet/top-up-by-payment.test.ts`).
The cancel itself answers as it did.
