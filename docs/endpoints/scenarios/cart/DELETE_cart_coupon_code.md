---
id: DELETE /cart/coupon/{code}
auth: public
feature: cart
test: test/endpoint/cart/coupon.test.ts
dependsOn:
  - POST /cart/coupon
settings:
  - coupons_max_per_cart
i18n: n/a
notes: "🔴 A code the basket is not carrying is a 404 — never a 'remove them all'. Shares a handler with DELETE /cart/coupon, so every scenario asserts what SURVIVES."
perf:
  notBenchable: "removes the code it names: measured, the first request answers 200 and every other one 404, so a load test measures the refusal"
---

# DELETE /cart/coupon/{code} — scenarios

- **Auth:** public (`authenticateOptional`) · **Feature:** `cart`
- **Test:** `test/endpoint/cart/coupon.test.ts`

## 🔴 Every scenario here asserts what survives, not what went

This route and `DELETE /cart/coupon` share one controller function, told apart only by whether
`request.params.code` is present. So the failure this endpoint invites is precise: a lost path
parameter turns "remove this code" into "remove them all" — and it answers **200** while doing it,
with a body that looks entirely reasonable.

A scenario that checked the status, or even that checked the named code was gone, would pass. Both
are true in the broken case. The only assertion that separates them is **what is still attached**,
so every scenario in this file ends on the survivors.

**Measured:** forcing the handler to `removeCouponFromCart(cart, undefined)` turns S1–S7 red and
leaves the five `DELETE /cart/coupon` scenarios green. That asymmetry is the design working: the
clear-all route agrees with the broken handler, so it can never be the thing that catches it.

## 🔴 An unknown code is a 404, and that is the deliberate opposite of the line delete

`removeCouponFromCart` refuses a code the basket is not carrying rather than treating it as a no-op:

```ts
if (!coupon || !cart.coupons.some((row) => row.couponId === coupon.id)) {
  throw new NotFoundError({ messageKey: "coupon.not_found" });
}
```

Note the asymmetry with `DELETE /cart/lines/{productId}`, which answers **200** for a piece the
basket never held. The two are opposite on purpose and the difference is what a wrong guess costs. A
line the customer does not have is nothing lost; a coupon typo that fell through to "remove them
all" would destroy a discount they had earned. So the removal that could destroy is loud, and the
one that cannot is quiet.

S4 is the scenario that matters most in this file: it names a code that **exists but is not on this
basket**, which is the shape a typo actually takes, and asserts both attached codes are still there.

## The survivor's discount is recomputed, not merely relabelled

Codes compound in application order, so removing the first changes what the second is worth. After
`HALF` (50%) comes off a 100000 basket, `TENTH` must be worth 10000 — ten percent of the **full**
basket — not the 5000 it was worth while stacked behind `HALF`. S1 asserts the number for exactly
that reason: a handler that detached the row without re-resolving the remaining codes would leave
the survivor's discount frozen at its stacked value, and the total would be wrong by 5000 with every
individual field looking plausible.

## Case-insensitive on the way out as well as in

`findCouponByCode` is case-insensitive, and the removal goes through it. S3 asserts a lower-case path
segment removes an upper-case code — a customer copying a code out of an email will not match the
canonical case, and a removal that 404'd on case would be indistinguishable from a code they no
longer have.

| #   | Given / When                                              | Then                                                                                 | Class              |
| --- | --------------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| S1  | 🔴 `HALF` removed from a basket carrying `HALF` + `TENTH` | 200; **`TENTH` still applied**, recomputed to 10000 against the full basket; one row | happy + round-trip |
| S2  | a second input — `TENTH` removed instead                  | 200; `HALF` survives at 50000; total 50000                                           | happy + round-trip |
| S3  | the code given in lower case                              | 200; the upper-case code is removed and the other survives                           | happy              |
| S4  | 🔴 a code that exists but is **not on this basket**       | **404**; both attached codes are still there — never a "remove them all"             | notfound           |
| S5  | a code that was never minted                              | 404, identical to S4; both codes still attached                                      | notfound           |
| S6  | the same code removed twice                               | 200 then 404; the other code is still applied                                        | conflict           |
| S7  | 🔴 two baskets carrying the same code; removed from one   | the OTHER basket still carries both                                                  | ownership          |
| S8  | 🔴 the `cart` feature switched off                        | 404; both codes still attached — the refusal removed nothing                         | feature-gate       |

**Not applicable:** `validation` (the only input is a path string bounded at 64 by
`couponCodeParamsSchema`; an unmatched value is S4/S5), `unauth`/`forbidden` (public), `list`,
`locale`, `pii` (the response is a cart — `GET_cart.md` S11/S12).

`ratelimit` — rate-limited by the `public-unauthenticated` tier (100/minute, keyed by IP); not
asserted by exhausting it, because the limiter's state is not reset between tests the way the
database is.

**A note on S8 and S4 sharing a status.** Both answer 404, for different reasons — the feature is
not installed, versus the code is not on the basket. They are distinguishable by their error
`message`, not by their status, and no client should be asked to tell them apart. Recorded because
a reader comparing the two rows will otherwise assume one of them is redundant.
