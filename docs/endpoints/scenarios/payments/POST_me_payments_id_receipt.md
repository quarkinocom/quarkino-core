---
id: POST /me/payments/{id}/receipt
auth: user
feature: payments
test: test/endpoint/payments/receipt.test.ts
dependsOn:
  - POST /me/payments/{id}/receipt/upload
settings: []
i18n: error messages only
notes: "🔴 A claim is not a payment: it moves the attempt to CLAIMED and tells ops. Money is written only when an operator confirms."
perf:
  notBenchable: "a conditional write plus a notification enqueue"
---

# POST /me/payments/{id}/receipt — scenarios

- **Auth:** user · **Feature:** `payments`
- **Test:** `test/endpoint/payments/receipt.test.ts`

`{ reference?, receiptAssetId? }`, at least one. The payment becomes `CLAIMED`; ops is told the kind and the
amount (`payments.receipt_submitted`), once per payment.

## 🔴 Whose receipt, for which payment

The asset must be the caller's own upload, carry the intent of THIS payment, and not be spent. S4
tries the three ways round that: a receipt uploaded for another payment, another person's receipt,
and the same receipt a second time. Each is the one 422 the order's receipt route has
given since #1091, with one message for every reason: a refusal that told "no such file" from "not
yours" would say which ids exist.

| #   | Given / When                                                        | Then                                                                                        | Class               |
| --- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------- |
| S1  | 🔴 AC6: an uploaded receipt                                         | 200 `CLAIMED`; the receipt spent; ops told kind and amount once                             | happy + round-trip  |
| S2  | a bank reference alone; then a second proof                         | `CLAIMED`; the second moves nothing and tells nobody; the half it leaves out is kept (#257) | happy + idempotency |
| S3  | no proof at all                                                     | 422; stays `PENDING`                                                                        | validation          |
| S4  | 🔴 AC9: a receipt of another payment; of another person; used twice | 422 `payment.receipt_asset_not_found`, one message; unclaimed                               | ownership           |
| S5  | 🔴 AC9: another person's payment; no session                        | 404, not claimed; 401                                                                       | ownership + unauth  |
| S6  | a gateway's payment; a settled one                                  | 409 `payments.not_awaiting_receipt`                                                         | conflict            |
| S7  | a stray property                                                    | 400 naming it                                                                               | validation          |
| S8  | the `payments` feature off                                          | 404; nothing claimed                                                                        | feature-gate        |

**Not applicable:** `forbidden` (S5), `list`, `locale`.
