---
id: DELETE /admin/orders/drafts/{id}/coupons/{code}
auth: admin
feature: "—"
test: test/endpoint/admin/order-desk-judgement.test.ts
dependsOn: ["POST /admin/orders/drafts/{id}/coupons"]
settings: []
i18n: error messages only
notes: "400 on a missing If-Match, declared since #994. Asserted against the pre-coupon total, not against a zeroed discount."
---

# DELETE /admin/orders/drafts/{id}/coupons/{code} — taking the code back off

- **Tier:** 3 · **Auth:** admin (`order_desk.edit`)
- **Test:** `test/endpoint/admin/order-desk-judgement.test.ts`

## The money goes back, and the code goes with it

S1 asserts three things after the removal: the discount is zero, the **total is the original figure**,
and `couponCode` is null. The total is the one that matters — a removal that cleared the discount
column and left the total where the coupon had put it would satisfy the other two and charge the
customer the discounted price with no discount on the order.

## The 400 it refuses with, declared since #994

A missing `If-Match` is refused **400 `REQUEST_VALIDATION`**, and the route says so since W7.6. It
declared 200, 401, 403, 404 and 409 for the life of the endpoint — one of the desk's ten.

| #   | Given / When                    | Then                                       | Class              |
| --- | ------------------------------- | ------------------------------------------ | ------------------ |
| S1  | a draft carrying `TENOFF`       | 200; discount 0, total restored, code null | happy + round-trip |
| S2  | 🔴 no `If-Match`                | **400** — declared since #994              | validation         |
| S3  | a code that is not on the draft | refused                                    | notfound           |
| S4  | no cookie; an orders-only admin | 401; 403                                   | unauth + forbidden |

**Not applicable:** `list`, `ownership`, `feature-gate`, `locale`, `pii`, `ratelimit`.
