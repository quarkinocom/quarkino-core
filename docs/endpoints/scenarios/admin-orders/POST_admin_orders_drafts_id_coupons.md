---
id: POST /admin/orders/drafts/{id}/coupons
auth: admin
feature: "—"
test: test/endpoint/admin/order-desk-judgement.test.ts
dependsOn: [POST /admin/orders/drafts]
settings: [coupons_max_per_cart]
i18n: error messages only
notes: "🔴 The existing coverage is titled 'takes off exactly what it takes off a cart' and never touches a cart. Halving the CART adapter leaves it green and this red."
---

# POST /admin/orders/drafts/{id}/coupons — a published code, applied at the desk

- **Tier:** 3 · **Auth:** admin (`order_desk.edit`)
- **Test:** `test/endpoint/admin/order-desk-judgement.test.ts`

## 🔴 The criterion is a comparison, and the comparison was not being made

AC8: _"A code applied at the desk takes off exactly what it takes off a cart, because both go through
one evaluator over a `CouponSubject` rather than two implementations that agree today."_

`order-desk-shipping.test.ts` carries a scenario with almost that title. It applies `TENOFF` to a
100000 draft and asserts `discountCents === 10000`. That is **arithmetic**: 10% of 100000. No cart
appears in it, so it cannot see the property its own title names.

S2 computes **both sides** from the same piece and the same code — a guest cart through
`POST /cart/lines` and `POST /cart/coupon`, and a draft through this endpoint — and asserts the two
numbers are equal without writing either into the test. The price is 137000 rather than a round
number so a rounding difference would show.

**Measured, with the cart adapter alone halving its subject:**

|                         | existing scenario | S2                                       |
| ----------------------- | ----------------- | ---------------------------------------- |
| desk adapter broken     | red               | red                                      |
| **cart adapter broken** | **green**         | **red** — _desk 13700 against cart 6850_ |

The two are complementary rather than one replacing the other: the existing assertion pins the desk's
absolute number, which catches a change in the shared evaluator that moves both sides together, and
S2 catches a divergence that moves one. Keeping both is the same conclusion the hold list reached by
the same method.

| #   | Given / When                                | Then                                        | Class               |
| --- | ------------------------------------------- | ------------------------------------------- | ------------------- |
| S1  | `TENOFF` on a 100000 draft                  | 200; 10000 off; the code on the order       | happy + round-trip  |
| S2  | 🔴 the same code and piece, cart and desk   | the two discounts are equal                 | round-trip          |
| S3  | an unknown code                             | refused; nothing attached, discount still 0 | validation          |
| S4  | 🔴 no `code`                                | **400** — declared since #994               | validation          |
| S5  | no `If-Match`; an unknown draft; the actors | 400; 404; 401; 403                          | validation + unauth |

**Not applicable:** `list`, `ownership`, `feature-gate`, `locale`, `pii`, `ratelimit`. The
`coupons_max_per_cart` limit is `order-desk-shipping.test.ts` AC6.
