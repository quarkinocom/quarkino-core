---
id: DELETE /admin/orders/drafts/{id}/adjustment
auth: admin
feature: "—"
test: test/endpoint/admin/order-desk-judgement.test.ts
dependsOn: ["PUT /admin/orders/drafts/{id}/adjustment"]
settings: []
i18n: error messages only
notes: "400 on a missing If-Match, declared since #994. The round-trip is the RETURN to the catalogue figure, not merely a zeroed discount."
---

# DELETE /admin/orders/drafts/{id}/adjustment — taking the discount back off

- **Tier:** 3 · **Auth:** admin (`order_desk.edit`)
- **Test:** `test/endpoint/admin/order-desk-judgement.test.ts`

## Asserted against the figure from before the discount, not against zero

S1 records the order's total **before** any adjustment, applies one, asserts it moved, then removes it
and asserts the total is the original number again. Asserting only `discountCents === 0` would pass
against a removal that zeroed the discount and left the total where the discount had put it — which
is the failure worth excluding, because the total is what the customer pays.

## The 400 it refuses with, declared since #994

A missing `If-Match` is refused **400 `REQUEST_VALIDATION`**, and the route says so since W7.6. It
declared 200, 401, 403, 404 and 409 while the sibling `PUT` one screen up declared the 400 — the
kind of disagreement between two routes sharing a header schema that only a derivation finds.

| #   | Given / When                   | Then                                              | Class              |
| --- | ------------------------------ | ------------------------------------------------- | ------------------ |
| S1  | a draft carrying an adjustment | 200; the total is the pre-adjustment figure again | happy + round-trip |
| S2  | 🔴 no `If-Match`               | **400** — declared since #994                     | validation         |
| S3  | an unknown draft; the actors   | 404; 401; 403                                     | notfound + unauth  |

**Not applicable:** `list`, `ownership`, `feature-gate`, `locale`, `pii`, `ratelimit`, `conflict`.
