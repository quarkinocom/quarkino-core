---
id: GET /me/memberships/{id}/renewals/{cycleNumber}/invoice
auth: user
feature: "—"
test: test/endpoint/account/membership-renewal-invoice.test.ts
dependsOn:
  - GET /me/memberships
settings: []
i18n: n/a
perf:
  notBenchable: "the first download queues a Typst render; a load test measures the renderer and the queue"
notes: "✅ F-159 — a renewal has no order, so the member could read an invoice number and not open the invoice."
---

# GET /me/memberships/{id}/renewals/{cycleNumber}/invoice — scenarios

- **Auth:** user
- **Depends on:** `GET /me/memberships`
- **Test:** `test/endpoint/account/membership-renewal-invoice.test.ts`

## ✅ A renewal's invoice could be named and not opened — F-159

Every paid renewal is a cycle with one invoice and no order. `GET /me/memberships/{id}` shows its
`documentNumber`, but the document routes (`/me/orders/{id}/documents/{documentId}/pdf`) hang off
an order, so there was no way to open it. This route serves the same branded PDF through the
membership: the same render, the same queue and the same two answers, the file when it is ready in
time and `202` with the render's state to retry on when it is not.

The lookup goes through the subscription's owner in one query. Another account's membership, a
cycle number that does not exist, a cycle not yet paid and a cycle paid by an order (whose invoice
is the order's) are one and the same 404, byte for byte (S3), and a refused request queues nothing.

| #   | Given / When                                                         | Then                                                             | Class      |
| --- | -------------------------------------------------------------------- | ---------------------------------------------------------------- | ---------- |
| S1  | 🔴 a paid renewal whose invoice is rendered                          | 200 `application/pdf`, `%PDF-`, the document number as file name | happy      |
| S2  | a render still in flight                                             | 202 with `render.status` `PENDING`                               | retry      |
| S3  | 🔒 another account's membership; a cycle that does not exist; unpaid | 404, byte-identical; no render queued                            | ownership  |
| S4  | no cookie                                                            | 401                                                              | unauth     |
| S5  | a cycle number that is not a number                                  | 400 `REQUEST_VALIDATION`                                         | validation |

**Not applicable:** `forbidden` (ownership answers 404), `feature-gate`, `list`, `locale` (the page
follows the requester's language like an order's), `pii` (the member's own invoice),
`ratelimit` (30 in 10 minutes, as an order's document, asserted by the shared rate-limit meta test).
