---
id: GET /cart/shipping-quote
auth: public
feature: cart
test: test/endpoint/cart/shipping-quote.test.ts
dependsOn:
  - POST /cart/lines
settings:
  - shipping_active
  - shipping_free_threshold_basis
i18n: n/a
perf:
  notBenchable: "reads the cart a cookie names, and the benchmark's fixtures hold no basket with a priced line in a shipping zone, so a measurement would price an empty basket; the work is the checkout's own resolution over the cart's lines, which the cart read already measures"
notes: "What shipping costs for THIS basket at a destination: the same question checkout asks, with the cart's own lines and sum. The offers endpoint answers a destination alone."
---

# GET /cart/shipping-quote — scenarios

- **Auth:** public (`authenticateOptional`; the cart cookie is the credential, as on `GET /cart/`)
- **Feature:** `cart` · **Test:** `test/endpoint/cart/shipping-quote.test.ts`

## Why it exists (F-494)

`GET /shipping/offers` takes a destination and nothing else, so a rule that prices the basket (per
item, by weight, by value, free over a threshold) could not be seen until the order existed. This
route runs the checkout's own resolution (`resolveShippingOffers`) over the lines the cart holds, at
the prices the cart shows, for the destination in the query string. A basket with nothing that ships
is quoted as an empty basket, not refused.

The answer is read-only and never cached: it depends on a cookie and on the basket.

## Free shipping

A method with a `free_over_threshold` rule carries `freeShipping{thresholdMinor, remainingMinor}`:
how much more this basket needs for the delivery to be free, 0 once it is there. The threshold is
measured against the shipped lines before the basket's codes take their discount, as it always was,
or after it where the shop sets the sale rule `shipping_free_threshold_basis` to `after_discount`.
Both are common (WooCommerce's free-shipping method lets a shop choose whether its minimum is read
before coupons; Shopify reads a cart's price after its discounts), so the default keeps the shop's
behaviour. The checkout's composition reads the same rule with the same discount, so the quote and
the fee charged agree. A code that pays the delivery (a `FREE_SHIPPING` rule) quotes every offer at
0, with `coupon:free_shipping` in `appliedRules`, as the checkout charges it. `GET /shipping/offers`
has no basket, and carries no `freeShipping`.

| #   | Given / When                                                                                             | Then                                                                                                                                                                        | Class              |
| --- | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | 🔴 one piece, then two, in a zone with a per-item method                                                 | 200; the method's price is 5.00, then 10.00 — it follows the basket                                                                                                         | happy + round-trip |
| S2  | no cart at all, then any read                                                                            | 200; `cache-control: private, no-store`; an empty basket priced at 0                                                                                                        | happy              |
| S3  | a country that is not two letters, and no destination at all                                             | 400 naming `country`                                                                                                                                                        | validation         |
| S4  | 🔴 100.00 in the basket, a method free over 200.00 (`free-shipping.test.ts` S1)                          | 200; the fee, and `freeShipping: {thresholdMinor: 20000, remainingMinor: 10000}`                                                                                            | happy              |
| S5  | 250.00 in the basket (`free-shipping.test.ts` S2)                                                        | 200; 0, `remainingMinor: 0`                                                                                                                                                 | happy              |
| S6  | 🔴 210.00 and a 10% code; then the basis set to `after_discount` (`free-shipping.test.ts` S3)            | 200; free before discount (the default); after it, the fee and 11.00 to go, and checkout charges the fee                                                                    | happy + round-trip |
| S7  | the same basket checked out under the default basis (`free-shipping.test.ts` S4)                         | 201; the order's shipping is 0                                                                                                                                              | round-trip         |
| S8  | 🔴 a code that pays the delivery (`free-shipping.test.ts` S5)                                            | 200; every offer at 0, `appliedRules` holds `coupon:free_shipping`                                                                                                          | happy              |
| S9  | a method with no threshold; `GET /shipping/offers` (`free-shipping.test.ts` S6)                          | no `freeShipping` on either                                                                                                                                                 | happy              |
| S10 | 🔴 a free-over threshold in dollars, a basket in euros; no rate stored, then a rate; just under and over | the method is not offered without a rate; with one the threshold is compared converted: free over it, the fee under it (#172); `freeShipping` reads the converted threshold | happy              |

**Not applicable:** `forbidden` and `unauth` (public: the cookie only selects whose basket is
priced, and a basket that is not the caller's cannot be named), `notfound` (an unknown cart token is
no token, as on `GET /cart/`), `conflict` (a read), `list` (one answer, not a collection), `ratelimit`
(the `public-unauthenticated` tier, as for every public endpoint; not exhausted here for the reason
`GET /cart/` gives), `pii` (the body holds method ids and amounts, nothing about the buyer), `locale`
(no translatable string is produced).
