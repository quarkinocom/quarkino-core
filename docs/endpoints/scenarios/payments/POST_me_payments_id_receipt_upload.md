---
id: POST /me/payments/{id}/receipt/upload
auth: user
feature: payments
test: test/endpoint/payments/receipt.test.ts
dependsOn:
  - POST /me/payments/
settings: []
i18n: error messages only
notes: "🔴 A receipt is private and is bound to ONE payment at upload: its intent is `payment_receipt:<payment id>`, so it cannot be claimed on another."
perf:
  notBenchable: "a multipart upload to object storage"
---

# POST /me/payments/{id}/receipt/upload — scenarios

- **Auth:** user · **Feature:** `payments`
- **Test:** `test/endpoint/payments/receipt.test.ts` (object storage is an in-memory double)

The bytes of a receipt for an open offline payment. The asset is stored `PRIVATE`, with the intent
`payment_receipt:<payment id>`, and the response is its id and nothing that could be fetched.

| #   | Given / When                                           | Then                                                          | Class                         |
| --- | ------------------------------------------------------ | ------------------------------------------------------------- | ----------------------------- |
| S1  | 🔴 AC6: an image for the caller's open offline payment | 201 `{ assetId }`; the asset private and bound to the payment | happy + round-trip            |
| S2  | a PDF; a file the policy does not accept               | taken; refused                                                | happy + validation            |
| S3  | a gateway's payment; a settled one                     | 409 `payments.not_awaiting_receipt`                           | conflict                      |
| S4  | 🔴 AC9: another person's payment; unknown; no session  | 404, 404, 401; **nothing stored**                             | ownership + notfound + unauth |
| S5  | the `payments` feature off                             | 404; nothing stored                                           | feature-gate                  |

**Not applicable:** `forbidden` (S4), `list`, `locale`, `idempotency` (two uploads are two assets;
the claim spends one).
