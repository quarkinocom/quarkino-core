---
id: DELETE /cart/lines/{productId}
auth: public
feature: cart
test: test/endpoint/cart/lines.test.ts
dependsOn:
  - POST /cart/lines
settings: []
i18n: n/a
notes: "🔴 Idempotent by design: removing a piece the basket never held is 200, not 404. The delete is scoped by cart id — scoped by product it would empty the neighbour's basket."
---

# DELETE /cart/lines/{productId} — scenarios

- **Auth:** public (`authenticateOptional`) · **Feature:** `cart`
- **Test:** `test/endpoint/cart/lines.test.ts`

## 🔴 The route only ever says 200, and that is a decision

`removeLineFromCart` calls `deleteMany` and ignores the count, so removing a piece the basket never
held is a 200 with an unchanged basket. There is no `notfound` on this endpoint.

That is defensible for a shop — a double-tapped remove button must not raise an error, and the
customer's intent ("this piece is not in my basket") is already satisfied — but it is a decision
rather than an accident, and S4 and S5 pin it so that changing it has to be deliberate. Note the
deliberate asymmetry with `DELETE /cart/coupon/{code}`, one document over, which **does** 404 on a
code the basket is not carrying. The difference is what a wrong guess costs: a coupon typo that fell
through to "remove them all" would destroy something the customer had earned, so it is refused
loudly.

## 🔴 The scope is the cart, and that is the only thing keeping baskets apart

`removeCartLine` filters on `{ cartId, productEntryId }`. Because adding does not reserve, two
baskets may hold the same piece at the same time — so a delete scoped by product alone would empty a
stranger's basket and return 200 to both of them. Nothing else on this path would notice.

S6 is written for exactly that: it puts one piece in two baskets, removes it from one, and asserts
the **other basket still has it**. **Measured:** dropping `cartId` from the `deleteMany` turns S6
red and leaves the other fifteen scenarios in the file green — which is what a scenario written for
one failure should do.

## An emptied basket is still a basket

The cart row is never auto-deleted. S3 asserts the same cookie still finds the same cart id after
the last line goes, because the alternative — a swept cart and a silently new basket on the next
page load — is invisible until a customer loses something.

| #   | Given / When                                                          | Then                                                                                | Class              |
| --- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ------------------ |
| S1  | the only piece in the basket                                          | 200; the basket is empty, the subtotal is 0, the row is **gone**                    | happy + round-trip |
| S2  | one of two pieces                                                     | 200; the other survives with the correct subtotal; only the named row is gone       | happy + round-trip |
| S3  | the basket after its last line is removed                             | the same cookie still finds the same cart id; the cart row survives                 | round-trip         |
| S4  | a piece the basket never held                                         | 200 and an unchanged basket — idempotent, not a 404                                 | notfound (n/a)     |
| S5  | the same piece removed twice                                          | 200 then 200; no rows left                                                          | conflict           |
| S6  | 🔴 one piece in two baskets, removed from one                         | the OTHER basket still holds it; one row remains, not zero                          | ownership          |
| S7  | 🔴 the `cart` feature switched off                                    | 404, and the line is still on the row — the refusal removed nothing                 | feature-gate       |
| S20 | two sizes of one product; `?productUnitId=` naming one; then no query | the named size's line goes and the other stays; then every line of the product goes | `happy`            |

**Not applicable:** `validation` (the only input is a path string; any value is well-formed and an
unmatched one is S4), `unauth`/`forbidden` (public), `list`, `locale`, `pii`, `ratelimit` — every endpoint here is rate-limited by the `public-unauthenticated` tier (100/minute, keyed by IP, `src/config/rate-limit-tiers.ts`); none declares a bespoke limit and none is in `METERED_ENDPOINTS`. Not asserted by exhausting it: the limiter's state is not reset between tests the way the database is, so 101 requests would leave every later scenario in the file sharing a spent allowance.

## One size of two (M79 T79.5)

The path names the product. A cart may hold several variants of it, so `productUnitId` in the query
removes that variant's line alone. Without it every line of the product goes, which for a product
without variants is the one line it always was. S20 is held by
`test/endpoint/checkout/variants.test.ts`.
