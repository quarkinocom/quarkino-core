---
id: POST /cart/coupon
auth: public
feature: cart
test: test/endpoint/cart/coupon.test.ts
dependsOn:
  - POST /cart/lines
settings:
  - coupons_max_per_cart
i18n: per-locale
notes: "Gated on `cart` and on `coupons` (#839): with discounts off the door answers 404 and a code already on a basket stops discounting. A refusal must attach nothing."
perf:
  notBenchable: 'applies a code to a basket once: measured, the first request answers 200 and every other one the 422 "already on your basket", so a load test measures the refusal'
---

# POST /cart/coupon — scenarios

- **Auth:** public (`authenticateOptional`) · **Feature:** `cart` and `coupons` (#839, see below)
- **Settings:** `coupons_max_per_cart` (per content type, resolved **with** the `product` key)
- **Test:** `test/endpoint/cart/coupon.test.ts`

## The `coupons` feature reaches this endpoint, in two places (#839, repaired)

`POST /cart/coupon` and the two other coupon routes sit in a nested scope,
`featureGated("coupons", couponRoutes)`, inside the `cart` gate. An outer scope's hooks run first,
so `cart` is checked before `coupons`: a shop with no cart does not disclose that it has a coupon
engine. With `coupons` switched off, the door answers **404** (a disabled feature behaves as if it
were never installed, M23 D3) and attaches nothing (S9).

The door is only half of it. A basket that already carries codes never comes back through this
route, so `resolveCartDiscounts` is where the money stops: with `coupons` off, the next read of the
cart drops every attached code as "no longer available", detaches the rows, and reports
`discountMinor: 0` (S9b). The engine is switched off and the catalogue is not destroyed, so
turning `coupons` back on makes the same code apply again (S9c). Before the repair, `coupons` gated
only the admin screens, and every code in the database kept discounting baskets on an instance whose
operator believed discounts were off.

## Every refusal must attach nothing

Each 422 in this file is also an assertion that `cart_coupons` is unchanged. A code that is rejected
but still recorded would discount the basket on the _next_ read — this endpoint's response would
look right and the money would be wrong an hour later. That is the version of the bug that reaches
an invoice, and it is invisible to a test that only checks the status.

## An unknown code and an inactive code answer identically

Both are 422 with the same shape (`coupon.code_invalid`). That is deliberate: distinguishable
answers would turn the endpoint into an oracle for which codes are real, and codes are guessable in
a way ids are not. S4 and S5 are separate scenarios so that a future change which starts
distinguishing them fails here rather than being noticed by somebody enumerating.

## Codes compound in application order — and where that is tested

`resolveCartDiscounts` evaluates each code against the cart **as the codes before it leave it**,
ordered by `appliedAt` then coupon id. Two 50% codes therefore leave a quarter standing, not
nothing, and no combination can reach below zero.

That arithmetic is already held by `test/integration/cart-api.test.ts`
(_"takes a second code up to the limit, itemizing what each one took off"_) and is **deliberately
not restated here** — two tests of one rule disagree the day the rule changes. What these scenarios
own is the endpoint contract: which codes end up attached, what the refusals are, and whether the
totals follow.

## The locale of a refusal is not the same question as the locale of a drop

A code that is rejected _at application_ raises an error whose message the error layer localizes. A
code that stops being eligible _later_ is dropped on the next read and carries an i18n key that the
controller resolves into `couponsDropped[].reason`. S10 exercises the second, because it is the only
translatable string a cart body carries and it is the one a customer will actually be confused by:
`"This code is not active."` in English, `"این کد فعال نیست."` under `?locale=fa`.

S10 also asserts the drop is a **detachment**, not a hiding: the row is gone and the discount is 0.
A code that were merely hidden would come back on a later read.

| #   | Given / When                                                 | Then                                                                                   | Class              |
| --- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------- | ------------------ |
| S1  | a 10% code on a 100000 basket                                | 200; itemised at 10000; total 90000; the `cart_coupons` row exists                     | happy + round-trip |
| S2  | a second input — a FIXED 5000 code on a different basket     | 200; discount 5000, total 75000                                                        | happy              |
| S3  | the code typed in lower case                                 | 200; matched case-insensitively and echoed in its canonical case                       | happy              |
| S4  | an unknown code                                              | 422; nothing attached; the total is untouched                                          | validation         |
| S5  | an inactive code                                             | 422, **identical** to S4 — not an oracle for which codes exist                         | validation         |
| S5b | another organisation's code, then the basket's own           | 422, byte-identical to an unknown code, nothing attached; the own code applies (#1076) | security           |
| S6  | the same code twice (second time in lower case)              | 422; the first stays attached; still one row                                           | conflict           |
| S7  | a second code with `coupons_max_per_cart: 1`                 | 422 naming the limit; still one row                                                    | conflict           |
| S8  | no `code`; `""`; 65 characters; an undeclared property       | 400 each, naming `code` where applicable; nothing attached                             | validation         |
| S9  | 🔴 a valid code with the **`coupons` feature off**           | 404; nothing attached; the basket total is untouched (#839)                            | feature-gate       |
| S9b | 🔴 a code already on the basket, then `coupons` switched off | the next read shows discount 0, the code in `couponsDropped`, and the row detached     | feature-gate       |
| S9c | the feature switched back on                                 | the same code applies again — the catalogue was not destroyed                          | feature-gate       |
| S10 | 🔴 an applied code deactivated, then read in `en` and `fa`   | dropped with a localized reason; discount back to 0; the row is **gone**               | locale             |
| S11 | 🔴 the `cart` feature switched off                           | 404; nothing attached                                                                  | feature-gate       |

**Not applicable:** `unauth`/`forbidden` (public), `notfound` (an unknown code is a 422 here, by
design — the 404 belongs to the removal, where the code is a path segment), `ownership` (a code
attaches only to the basket the cookie names; the cross-basket question is asserted on both DELETEs,
where a wrong scope destroys), `list`, `pii` (the response is a cart — `GET_cart.md` S11/S12),
`ratelimit` — every endpoint here is rate-limited by the `public-unauthenticated` tier (100/minute, keyed by IP, `src/config/rate-limit-tiers.ts`); none declares a bespoke limit and none is in `METERED_ENDPOINTS`. Not asserted by exhausting it: the limiter's state is not reset between tests the way the database is, so 101 requests would leave every later scenario in the file sharing a spent allowance.

Worth revisiting separately: this endpoint accepts a **guessable secret** from an anonymous caller and answers differently for a real one, so the public tier is also the only bound on code guessing — 100 attempts a minute per address, against a code space the shop chooses. `METERED_ENDPOINTS` exists for exactly this kind of judgement and does not currently list it.

## Another organisation's code is an unknown code (#1076)

Codes are unique across the instance, and the lookup by code used to answer for any organisation's
promotion. Measured before the fix, on a storefront basket (every storefront basket is root's — a public
request carries no organisation, #1123): beta's code answered **200**, was attached to the basket and
judged under beta's rules, and was then dropped on the next read as "no longer available". No money
moved, but the 200 told the caller the code existed where an unknown one gets 422 — an oracle for
another shop's private promotions — and a code whose conditions failed would have answered with beta's
own reason.

The code is looked up in the basket's organisation now, so another organisation's code is not found:
the same 422, byte for byte, as S4. The desk, the redemption claim at checkout and the usage counters
resolve codes the same way, and there is no unscoped lookup by code left in the tree.
