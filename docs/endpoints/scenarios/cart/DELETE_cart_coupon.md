---
id: DELETE /cart/coupon
auth: public
feature: cart
test: test/endpoint/cart/coupon.test.ts
dependsOn:
  - POST /cart/coupon
settings:
  - coupons_max_per_cart
i18n: n/a
notes: "Shares a handler with DELETE /cart/coupon/{code}, told apart only by whether the path parameter is present. Scoped by cart id — scoped by coupon id it would strip every basket carrying the same code."
---

# DELETE /cart/coupon — scenarios

- **Auth:** public (`authenticateOptional`) · **Feature:** `cart`
- **Test:** `test/endpoint/cart/coupon.test.ts`

## 🔴 Two routes, one handler

`DELETE /cart/coupon` and `DELETE /cart/coupon/{code}` are the **same** controller function.
`deleteCoupon` branches on whether `request.params.code` is present:

```ts
const updated = await removeCouponFromCart(cart, request.params.code);
```

That is compact and it is the risk. The failure mode runs one way only: a path parameter that goes
missing turns "remove this code" into "remove them all", silently, for a customer who mistyped one
code. The reverse cannot happen — this route has no parameter to lose.

So the dangerous scenarios live in `DELETE_cart_coupon_code.md`, and what this document owns is the
half that must keep working: clearing really does clear, and it clears **only this basket**.

**Measured:** forcing the handler to pass `undefined` unconditionally turns seven scenarios red in
`DELETE /cart/coupon/{code}` and leaves all five here green — which is the right shape. A change
that breaks the single-code route must not be masked by the clear-all route agreeing with it.

## 🔴 The scope is the cart

`removeCartCoupons(cartId, couponId?)` filters on `cartId` first. A promotion is shared — many
baskets carry the same code at once — so a clear scoped by coupon id would strip every one of them
and answer 200 to the customer who asked. S4 puts the same two codes on two baskets, clears one, and
asserts the **other still has both**.

## Idempotent, because the customer's intent is a state

Clearing a basket that carries no codes is a 200. The request means "no codes on this basket", and
that is already true. There is no 404 here, and there should not be: nothing was named that could be
missing. Contrast the single-code route, where something _was_ named.

| #   | Given / When                                           | Then                                                                            | Class              |
| --- | ------------------------------------------------------ | ------------------------------------------------------------------------------- | ------------------ |
| S1  | a basket carrying two codes                            | 200; no codes, discount 0, total back to the undiscounted one; **no rows left** | happy + round-trip |
| S2  | a second input — a basket carrying one code            | 200; cleared; total restored; no rows left                                      | happy + round-trip |
| S3  | a basket carrying no codes                             | 200 — idempotent, not a 404                                                     | conflict           |
| S4  | 🔴 two baskets with the same two codes; one is cleared | the OTHER basket still carries both; two rows remain, not zero                  | ownership          |
| S5  | 🔴 the `cart` feature switched off                     | 404, and both codes are still attached — the refusal removed nothing            | feature-gate       |

**Not applicable:** `validation` (no body, no params), `unauth`/`forbidden` (public),
`notfound` (nothing is named, so nothing can be missing — S3), `list`, `locale`, `pii` (the
response is a cart — `GET_cart.md` S11/S12).

`ratelimit` — rate-limited by the `public-unauthenticated` tier (100/minute, keyed by IP); not asserted by exhausting it, because the limiter's state is not reset between tests the way the database is.
