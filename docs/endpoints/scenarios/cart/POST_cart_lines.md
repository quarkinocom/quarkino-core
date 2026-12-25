---
id: POST /cart/lines
auth: public
feature: cart
test: test/endpoint/cart/lines.test.ts
dependsOn:
  - GET /cart/
settings:
  - pricing_enabled
i18n: n/a
notes: "🔴 Adding does NOT reserve; quantity above 1 only for a counted unit — two baskets may hold the same piece; the first to POST /cart/reserve wins. The duplicate 409 comes from a unique constraint, not from a read-then-decide."
perf:
  notBenchable: 'adds a one-of-one piece: measured, the first request answers 201 and every other one the 409 "already in your cart", so a load test measures the refusal'
---

# POST /cart/lines — scenarios

- **Auth:** public (`authenticateOptional`) · **Feature:** `cart`
- **Test:** `test/endpoint/cart/lines.test.ts`

## A line is one piece, and the uniqueness lives in the database

A single piece is one-of-one, and a second add of the same unit is a 409 raised by the
`cart_lines_one_line_per_unit` unique constraint — `addLineToCart` catches Prisma's `P2002` and maps
it. It is not a read-then-decide in the service. Since #246 the 409 carries `details.lineKey`, the
line's key, so a client changes the quantity with `PATCH /cart/lines/{lineKey}` instead of adding
again. `quantity` (default 1) may be more than 1 only for a counted unit with that many free; that
door and its money are held by `test/endpoint/cart/quantity.test.ts` and documented in
`PATCH_cart_lines_lineKey.md`.

That distinction is why S6 asserts the refusal **and** counts the rows. A service-level check would
pass a single-threaded test and lose a race; the constraint cannot. The test cannot prove the race
directly, but it can prove which mechanism is in play, which is the next best thing.

## 🔴 Adding does not reserve, and that is not an oversight

Two baskets may legitimately hold the same in-stock piece at once. The contention is resolved one
endpoint over, by `POST /cart/reserve`, on a first-come basis. So this endpoint deliberately has
**no** two-basket conflict scenario: putting one here would test the wrong door and would produce a
scenario that passes for a reason unrelated to its title.

The consequence worth knowing is asymmetric, and it caught this bundle out: once a piece has been
reserved by somebody else, _adding_ it is a 409 (`availability !== "in_stock"`). So a basket
containing a contested piece can only be assembled **before** the rival's hold. `reserve.test.ts` S4
was written the other way round first, got a 200, and read exactly like a missing all-or-nothing
guard.

## What "not available" means depends on what the piece is

Availability is a stock question and only a stock-holding kind has to answer it. A digital file is
not "in stock", it simply exists — so `requiresReservation(kind)` gates the check, and demanding the
field would make every downloadable product unbuyable. The sale **window**, by contrast, applies to
every kind: a season is about selling, not about stock.

## The currency guard is unreachable from this door — recorded, not tested

`addLineToCart` refuses a basket that would mix two transaction currencies. It cannot fire here.
`buildPriceContext` is called as `{ typeKey, userId }` with no requested currency, so
`currency === baseCurrency`, and both branches of the price resolver then return the same
`transactionCurrency` — `fromAuthored` returns `ctx.currency`, `convertOrKeep` returns
`ctx.baseCurrency`, and those are the same object's code.

A genuine mismatch needs a _requested_ currency different from the base, which no cart caller
supplies. So S8 asserts the invariant the guard defends — one currency, subtotal equal to the sum of
the lines — rather than pretending to trip it. Left in place: the service is not the only possible
caller, and removing a guard because today's single call site cannot reach it is how the next caller
gets hurt. This was written the other way first, with a two-currency fixture that quietly resolved
both pieces to EUR and passed while proving nothing.

| #   | Given / When                                                                    | Then                                                                                                     | Class              |
| --- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | a published, in-stock, priced piece into an empty basket                        | 201; the line is on the row with quantity 1 and the resolved price                                       | happy + round-trip |
| S2  | a second, different piece                                                       | 201; both lines present, subtotal is their sum, two rows exist                                           | happy + round-trip |
| S3  | a body with no `productId`                                                      | 400 `REQUEST_VALIDATION` naming `productId`; nothing written                                             | validation         |
| S4  | a body carrying an undeclared `count` (a near miss of `quantity`)               | 400 — `additionalProperties: false`; accepting and dropping it would sell one of 99                      | validation         |
| S5  | an unknown id, a DRAFT piece, and a soft-deleted piece                          | 404 for all three, never a 500 — unpublished is indistinguishable from absent                            | notfound           |
| S6  | 🔴 the same piece twice                                                         | 409, and exactly one row — the refusal came from the constraint, not from a count                        | conflict           |
| S7  | a piece already marked `sold`                                                   | 409; nothing enters the basket                                                                           | conflict           |
| S8  | two pieces in a shop that also defines USD                                      | one stated currency, and the subtotal equals the sum of the lines                                        | happy              |
| S9  | 🔴 the `cart` feature switched off                                              | 404, and no line was written by the refusal                                                              | feature-gate       |
| S20 | sizes M and L of one product, each added with its `productUnitId`; then M again | 201 twice: two lines, each with its `variant` (`productUnitId`, `optionValues`); then 409                | `happy`            |
| S21 | a product sold by variant, and no `productUnitId`                               | 422 naming `productUnitId` (`cart.variant_required`); nothing is written                                 | `validation`       |
| S22 | another product's unit, a retired one, one that does not exist                  | 404 for all three, the same as an unknown product                                                        | `notfound`         |
| S23 | a variant with its own price beside the product's                               | each line carries its own unit price: the variant's override, else the product's                         | `happy`            |
| S24 | 🔒 a unit of a product that is not published                                    | 404, with or without the unit                                                                            | `notfound`         |
| S25 | `quantity: 4` of a counted unit with 10 on the shelf                            | 201; the line and the row say 4; `lineTotalMinor` is four units (`quantity.test.ts`)                     | `happy`            |
| S26 | `quantity: 2` of a single piece; 4 of a unit with 3 free above its stop-sell    | 409 `cart.quantity_unavailable`, no number, nothing written (`quantity.test.ts`)                         | `conflict`         |
| S27 | the same unit twice                                                             | 409 `cart.piece_already_in_cart` with `details.lineKey` (`quantity.test.ts`)                             | `conflict`         |
| S28 | 🔴 a unit capped at 5, asked for 6, then 5                                      | 422 `cart.max_per_order` with the cap, no stock figure, nothing added; then 201 (`order-cap.test.ts` S2) | validation         |

**Not applicable:** `unauth` and `forbidden` (public; the cookie is the credential — see
`GET_cart.md`), `ownership` (a line can only be added to the basket the cookie names; the
cross-basket question is asserted on the DELETE, where a wrong scope would destroy data rather than
create it), `list`, `locale`, `pii` (the response is a cart, covered by `GET_cart.md` S11/S12),
`ratelimit` — every endpoint here is rate-limited by the `public-unauthenticated` tier (100/minute, keyed by IP, `src/config/rate-limit-tiers.ts`); none declares a bespoke limit and none is in `METERED_ENDPOINTS`. Not asserted by exhausting it: the limiter's state is not reset between tests the way the database is, so 101 requests would leave every later scenario in the file sharing a spent allowance.

**Contract note.** The route declares `response: { 201, 404, 409 }`, but `addLineToCart` can also
raise `ValidationError` → **422** (`cart.pricing_disabled`, `cart.currency_mismatch`). Undeclared
error statuses still reach the client correctly, but a client generated from the OpenAPI document
will not know about them.

## A product sold by variant (M79 T79.5)

A cart holds one line per unit, so two sizes of one shirt are two lines of one basket. `productUnitId`
says which variant; a product sold by variant is refused without it, and a product without variants
is added as before, by its id alone, and its line carries no `variant`. The unit is looked up only after the product was found published
in this storefront, so a unit is refused exactly where its product would be. A size that is held by
another cart or sold answers the 409 a one-of-one piece does, on its own: the other sizes are not
asked. S20 to S24 are held by `test/endpoint/checkout/variants.test.ts`, with both sizes in every case.
