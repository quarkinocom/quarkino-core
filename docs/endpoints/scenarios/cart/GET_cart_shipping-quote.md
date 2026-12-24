---
id: GET /cart/shipping-quote
auth: public
feature: cart
test: test/endpoint/cart/shipping-quote.test.ts
dependsOn:
  - POST /cart/lines
settings:
  - shipping_active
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

| #   | Given / When                                                                                             | Then                                                                                                                          | Class              |
| --- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | 🔴 one piece, then two, in a zone with a per-item method                                                 | 200; the method's price is 5.00, then 10.00 — it follows the basket                                                           | happy + round-trip |
| S2  | no cart at all, then any read                                                                            | 200; `cache-control: private, no-store`; an empty basket priced at 0                                                          | happy              |
| S4  | 🔴 a free-over threshold in dollars, a basket in euros; no rate stored, then a rate; just under and over | the method is not offered without a rate; with one the threshold is compared converted: free over it, the fee under it (#172) | happy              |
| S3  | a country that is not two letters, and no destination at all                                             | 400 naming `country`                                                                                                          | validation         |

**Not applicable:** `forbidden` and `unauth` (public: the cookie only selects whose basket is
priced, and a basket that is not the caller's cannot be named), `notfound` (an unknown cart token is
no token, as on `GET /cart/`), `conflict` (a read), `list` (one answer, not a collection), `ratelimit`
(the `public-unauthenticated` tier, as for every public endpoint; not exhausted here for the reason
`GET /cart/` gives), `pii` (the body holds method ids and amounts, nothing about the buyer), `locale`
(no translatable string is produced).
