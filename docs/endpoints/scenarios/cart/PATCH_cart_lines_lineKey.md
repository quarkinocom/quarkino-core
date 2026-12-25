---
id: PATCH /cart/lines/{lineKey}
auth: public
feature: cart
test: test/endpoint/cart/quantity.test.ts
dependsOn:
  - GET /cart/
  - POST /cart/lines
settings:
  - pricing_enabled
i18n: n/a
notes: "Only a COUNTED unit may be more than 1, and never more than other baskets and orders leave free. 0 removes the line. A changed quantity releases the line's reserve hold."
perf:
  notBenchable: "a write against one basket's one line: a load test measures the same row being set to the same number, which the service answers without a write"
---

# PATCH /cart/lines/{lineKey} — scenarios

- **Auth:** public (`authenticateOptional`) · **Feature:** `cart`
- **Test:** `test/endpoint/cart/quantity.test.ts`

## What a line's quantity is, and the money bug it starts from

`cart_lines.quantity` has existed since M38, and the order composer has always multiplied by it. The
cart did not. `buildCartView` summed `unitPriceMinor` once per line, and the coupon context handed
the engine a unit price where `CouponLine.unitPriceCents` is defined as the whole line. A line of
three cost one on the cart page, one in every coupon threshold and three at checkout. The resolved
line now carries `lineTotalMinor` (`unitPriceMinor × quantity`). It is the one number every sum over
a basket reads: the cart's money, the coupon context, the chain of reduced lines, the order desk's
coupon lines and the add-time money ceiling. The first describe of the test writes the quantity on
the row, below every door that sets it, so it holds whatever route put the number there.

## Saved for later

`saved: true`, sent alone, sets the line aside: it stays the person's, in the cart's `saved` at
today's price, and leaves the basket. The split is made where the cart is loaded
(`cart.repository.ts`), so `cart.lines` is the basket for every reader: the money, the codes, a
reserve, checkout, the order desk. A hold the line had is released. `saved: false` brings it back
through `addLineToCart`, so every refusal of an add applies and a refused one stays saved; an add of
the saved unit brings it back the same way. The one-line-per-unit rule still holds: a unit is in the
basket or saved, never both. Tests: `test/endpoint/cart/save-for-later.test.ts`.

## Who may have more than one

Only a **counted** unit (`tracksQuantity`). A single piece is one or nothing, whatever its kind: a
second copy of a one-of-one piece does not exist, and a digital product or a membership at quantity
three is not a thing this core sells. For a counted unit, the room is the unit's balance, less what
**other** baskets and orders hold, less the stop-sell threshold. This basket's own hold is not
counted against it. The number is read, not held: checkout takes the hold under the unit's lock, so
a race this read loses is refused there and never sold.

The refusal is one key, `cart.quantity_unavailable`, with no number. How much stock a shop has is not
the customer's to read. Whether a shop may choose to say it is an open decision, not settled here.

## The line is named by its key, not by the product

A cart may hold two sizes of one product, so the product id does not name a line. `lineKey` is the
variant's unit id for a line of a product sold by variant, and the product id otherwise. It is the
same value the cart answers with and the same value a duplicate add's 409 carries in
`details.lineKey`, so a client can turn a second tap into this request without reading the cart.

## Signing in keeps the number

A guest's line comes into the account's basket at its own quantity. Where both baskets hold the
same unit, the account's line stands at its own number and the guest's is dropped, as for a single
piece: the merge asks for no stock, so it never grows a line, and the account's number is the one
the buyer last chose there. Held by `quantity.test.ts` ("signing in carries a guest line's
quantity").

## A changed quantity releases the line's reserve hold

A hold placed by `POST /cart/reserve` was for the old number. Leaving it would keep stock off the
shelf for a count the customer no longer wants, and growing it in place would be a second reserve
door with its own all-or-nothing rules. Checkout holds the new number all-or-nothing anyway
(`checkout_auto_reserve`), so the line simply loses its early hold.

## Swapping a line to another size

`productUnitId` turns the line into another unit of the same product, at the line's quantity unless
`quantity` comes with it. Before, a shopper took the M out and found the L again, and the M's early
hold was given back before they knew whether the L could be had. The swap runs the add's own checks
(`addLineToCart`) for the new unit against the basket without the line it replaces, so a swap cannot
admit what an add would refuse. Only once the new line is written is the old one deleted and its
hold released; a refused swap leaves both as they were. The new unit is not held: a hold of one size
is not a hold of another, and checkout holds every line anyway. Tested in `unit-swap.test.ts`.

| #   | Given / When                                                                          | Then                                                                                                                                | Class              |
| --- | ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | a counted line of 1 set to 6                                                          | 200; `quantity: 6`, `lineTotalMinor` six units; the next read says the same                                                         | happy              |
| S2  | a counted line of 2 set to 0                                                          | 200; the line is gone, from the answer and from the table                                                                           | happy              |
| S3  | a line of 3 written on the row, then a cart read                                      | subtotal, total and `lineTotalMinor` are three units                                                                                | round-trip         |
| S4  | a coupon with a minimum only the quantity reaches                                     | the code applies and its percentage is of the whole line                                                                            | happy              |
| S5  | a quantity of 1000                                                                    | 400 `REQUEST_VALIDATION` naming `quantity`; nothing read                                                                            | validation         |
| S6  | a line of 2 asked for 4 when 3 are on the shelf                                       | 409 `cart.quantity_unavailable`, no number; the row still says 2                                                                    | conflict           |
| S7  | a key this basket does not hold, while another basket holds it                        | 404 `cart.line_not_found`; the other basket's row is untouched                                                                      | ownership          |
| S8  | a reserved line of 2 set to 5                                                         | the line's ACTIVE hold is released                                                                                                  | round-trip         |
| S9  | the `cart` feature switched off                                                       | 404, and the row keeps its quantity                                                                                                 | feature-gate       |
| S10 | 🔴 a held line of 2 of the M swapped to the L                                         | 200; one line, the L's key, quantity 2; the M's row and its hold are gone (`unit-swap.test.ts`)                                     | happy + round-trip |
| S11 | a swap with `quantity: 3`                                                             | the L at 3                                                                                                                          | happy              |
| S12 | 🔴 the L sold out                                                                     | 409 `cart.piece_no_longer_available`; the M and its hold stay                                                                       | conflict           |
| S13 | more of the L than it has free                                                        | 409 `cart.quantity_unavailable`, no number; the M stays at its quantity                                                             | conflict           |
| S14 | the L already a line                                                                  | 409 `cart.piece_already_in_cart`, `details.lineKey` the L's; two lines still                                                        | conflict           |
| S15 | a unit of another product; a retired unit                                             | 404 both; the M stays                                                                                                               | notfound           |
| S16 | an empty body; an unknown `lineKey` with a unit                                       | 400; 404 `cart.line_not_found`                                                                                                      | validation         |
| S17 | a line of 2 under a cap of 3 set to 4                                                 | 422 `cart.max_per_order`; the row keeps 2 (`order-cap.test.ts` S3); a swap to a capped unit is refused the same, by the add's check | validation         |
| S18 | 🔴 `saved: true` on one of two lines (`save-for-later.test.ts` S1)                    | 200; the line is in `saved`, out of `lines` and the money; a read says the same                                                     | happy + round-trip |
| S19 | `saved: false` after the price moved (S2)                                             | 200; back in `lines` at today's price                                                                                               | happy              |
| S20 | 🔴 `saved: false` on a piece sold meanwhile (S4)                                      | 409; the row stays saved, left out of `saved`, not deleted                                                                          | conflict           |
| S21 | `saved` as it already is (S5)                                                         | 200, nothing changed                                                                                                                | happy              |
| S22 | `saved` with `quantity`; `saved: "yes"`; an unknown key; a saved line's quantity (S6) | 400; 400; 404 `cart.line_not_found`; 404 `cart.line_not_found`                                                                      | validation         |
| S23 | 🔴 a reserved line saved (S7)                                                         | its ACTIVE hold is released; the other line's stays                                                                                 | round-trip         |
| S24 | a reserve with a saved line; a reserve of saved lines alone (S8)                      | the saved line is not held; 409 `cart.empty`                                                                                        | conflict           |
| S25 | 🔴 checkout of a basket beside a saved line (S11, S12)                                | 201; the order holds the basket; the saved line stays in the cart, saved, unheld. Saved alone: 400 `cart.empty`                     | round-trip         |

**Not applicable:** `unauth` and `forbidden` (public; the cookie is the credential, see
`GET_cart.md`), `list`, `locale`, `pii` (the answer is a cart, covered by `GET_cart.md` S11/S12),
`ratelimit`: the route is rate-limited by the `public-unauthenticated` tier (100/minute, keyed by IP,
`src/config/rate-limit-tiers.ts`) and declares no limit of its own. Not asserted by exhausting it,
for the reason `POST_cart_lines.md` gives.
