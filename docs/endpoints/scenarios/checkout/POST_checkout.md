---
id: POST /checkout/
auth: public
feature: checkout
test: test/endpoint/checkout/create.test.ts
dependsOn:
  - POST /cart/lines
  - GET /shipping/offers
settings:
  - checkout_guest_enabled
  - reserve_ttl_hours
i18n: n/a
notes: "🔴 Issue #863 — a repeated checkout on the same cart WITHOUT an Idempotency-Key makes a SECOND order for the same one-of-one piece; with one, the repeat is answered with the first order. Count orders FOR THE CART; a global count is a different question wearing the same shape."
perf:
  notBenchable: "places an order from a cart: every request changes what the next one finds (the cart, its reservations, each piece's availability), so no two requests measure the same operation; the placement's cost is held by the query and write budgets"
---

# POST /checkout/ — scenarios

- **Auth:** public (`authenticateOptional`) · **Feature:** `checkout`
- **Settings:** `checkout_guest_enabled`, `reserve_ttl_hours`
- **Test:** `test/endpoint/checkout/create.test.ts`

The single most consequential write in the product: it takes money's word for it, freezes the rules
that produced the total, and holds the stock.

## 🔴 A repeated checkout makes a second order — issue #863

The cart is never cleared by a successful checkout, and nothing asks whether the cart has already
produced an order. So a second `POST /checkout` on the same cart creates a second `pending_payment`
order **for the same one-of-one piece**. A double-click is enough; so is a browser Back and
resubmit, which is exactly what a customer does when a payment page is slow to appear.

The concurrent case is fine — ten consecutive runs of two simultaneous checkouts gave `201/409` and
exactly one order, ten out of ten. The mechanism is `holdCartForCheckout` treating a piece already
held **by this cart** as satisfied and continuing:

```ts
if (active) {
  if (active.cartId !== cartId) throw new UnavailablePiece(id); // held by someone else
  continue; // already ours
}
```

That `continue` is right for a customer resuming a checkout that failed at the payment step, and
wrong once the first one succeeded — then the hold means "an order already exists for this", not
"you may proceed".

## A repeat with an `Idempotency-Key` is answered with the order it placed

A client may send `Idempotency-Key` (16 to 128 characters; a UUID per press of "Place order"). A
repeat with the same key and the same body is answered with the first answer, `201` and the same
order, with `Idempotent-Replayed: true`, and places nothing. The same key with another body is 422
`idempotency.key_reused`. A repeat that arrives while the first is still running waits for it, up to
two seconds, then 409 `idempotency.in_progress`. A 5xx is not kept, so a retry after one runs again.

This closes #863 for a client that sends the key. A client that sends none is answered as before.

- **Whose record.** A signed-in buyer's is the account's, as on every other route. A guest's is named
  by the SHA-256 of this storefront's cart token; the token is in no column. A guest without a cart
  cookie has no cart to check out and is served without a record. The route opts in by naming its
  guest (`idempotency.guestOwner`); the plugin refuses any other route that is not authenticated.
- **The storefront is part of the attempt.** The fingerprint carries the storefront's organisation,
  so one person's key sent again on another storefront is refused, never answered with the first
  shop's order.
- **The answer is kept secret-boxed**: it is an order with an address, an email and a phone.
- **Known hole, left on purpose:** a guest who signs in between the two presses is a new owner, so the
  second press runs. Signing in merges the guest's basket into the account's and deletes it, while
  the guest's order keeps holding its pieces: the second press is refused on them (409
  `checkout.piece_unavailable`) until that order is paid, cancelled or expires. Nothing here reaches
  that order from the account's basket.

K1 to K6 are held by `test/endpoint/checkout/idempotency.test.ts`; the registration rule and the
storefront by `test/integration/idempotency-key.test.ts`.

## 🔴 Count orders FOR THE CART — the acceptance criterion's phrasing is load-bearing

AC 2 says _"asserted by counting `Order` rows for the cart, not by comparing two 200s"_. Both halves
matter, and the first one caught this bundle out: a **global** count of `Order` rows made a clean
concurrent run look like a race, because a neighbouring test in the same file had left an order
behind. The bug was very nearly filed with the wrong diagnosis.

**A global count is not a scoped count, and in a suite where every test seeds rows it is a different
question wearing the same shape.**

## Two documented decisions, asserted as decisions rather than filed as bugs

- **`shippingMethodId` is deliberately not `required`** in `checkoutBodySchema` (M29 T29.15): a
  basket of files has no courier to choose, and whether one is needed depends on the cart, which only
  the server can see. So a physical basket that omits it is refused by the **service** — a 400
  `BAD_REQUEST` with no `details.fields`, not a 400 `REQUEST_VALIDATION`. S7 asserts it that way, so
  moving the check into the schema fails here and gets read rather than assumed.
- **`taxClassKey` on an order line is not a configuration leak.** It says which class taxed that
  item. S10's leak assertion was written as a bare `taxClass` substring first and failed on it. A
  leak check that is too broad gets loosened by the next person rather than understood, so it names
  the whole-word configuration handles instead.

## Guest checkout is a 403, not a 404

`checkout_guest_enabled` off is a **403**: the endpoint exists and the shop has chosen not to sell to
people without an account. That is a different thing from a feature that is not installed, which is
the `checkout` feature's 404. S1 asserts both halves of the toggle in one scenario, because a
refusal that could not be turned into a success proves only half of a switch.

## What the snapshot is for, and where that is tested

`rulesSnapshot` freezes the tax and sale rules that produced the total, so a shop that changes its
VAT rate tomorrow does not change what this customer agreed to pay. S8 asserts only that the snapshot
**exists on the row** and never reaches the wire — this endpoint's half. That it **survives** a later
rule change is held by `test/integration/order-rules-snapshot.test.ts`, which moves the shop from 22%
to 10% and re-reads the order, its invoice and its refund. Not restated here: two tests of one rule
disagree the day the rule changes.

| #   | Given / When                                                                     | Then                                                                                                  | Class              |
| --- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | guest checkout off, then on                                                      | **403**, no order; then 201 and exactly one order for the cart                                        | feature-gate       |
| S2  | a guest basket with an address and consent                                       | 201; email, state and line on the rows                                                                | happy + round-trip |
| S3  | a second input — private pickup, no address                                      | 201; one order                                                                                        | happy              |
| S4  | 🔴 the same cart checked out twice                                               | **two orders for one piece** — issue #863, asserted as it behaves                                     | conflict           |
| S5  | an empty cart                                                                    | 400; no order                                                                                         | validation         |
| S6  | consent withheld; then home delivery with no address                             | refused both times; no order and no hold                                                              | validation         |
| S7  | no `shippingMethodId` on a physical basket; a stray property                     | 400 `BAD_REQUEST` (service) then 400 `REQUEST_VALIDATION` (schema); no order                          | validation         |
| S8  | 🔴 a successful order                                                            | `rulesSnapshot` is on the row and **not** on the wire                                                 | round-trip + pii   |
| S9  | 🔴 a piece already reserved by ANOTHER cart                                      | 409, and **no order** — a one-of-one piece cannot be sold twice                                       | conflict           |
| S10 | the response body                                                                | `no-store`; no credential material, no internal annotations, no shop configuration                    | pii                |
| S11 | a download, and nothing said about where the customer is (#1324)                 | 422 naming `billingCountry`; no order                                                                 | validation         |
| S12 | a download, `billingCountry` FR, an Italian shop                                 | 201; taxed at the French rate                                                                         | happy              |
| S13 | a download, the country from the header the shop named; then from one it did not | 201 at the French rate; 422 for the header nobody named                                               | happy + validation |
| S14 | a download, a shop that has not declared where it sells from                     | 201, as before                                                                                        | happy              |
| S15 | `billingCountry` that is not two letters                                         | 400 `REQUEST_VALIDATION`                                                                              | validation         |
| S20 | sizes M and L of one product in the cart                                         | 201; two order lines, each with its unit and its own money; both sizes held for the order             | happy              |
| S21 | M bought, paid, then cancelled, with L beside it                                 | M is held, sold, restocked; L is `in_stock` throughout and has no movement                            | round-trip         |
| S22 | M held by one checkout; another cart takes L                                     | 201 for both; one hold on each size                                                                   | conflict           |
| S23 | M with its own price, L at the product's                                         | each order line carries the price its cart line showed                                                | happy              |
| S24 | a variant retired while it is in the cart                                        | 409 `cart.variant_retired`, naming the product; no order; the cart then drops the line and checks out | conflict           |
| S25 | an order placed before its product was given variants, then paid and cancelled   | settles and restocks on the unit the line named, which the first variant promoted                     | round-trip         |
| K1  | a guest's checkout, then the same request with the same key                      | 201 twice, the same order, `Idempotent-Replayed: true`; one order; the token in no column             | happy + round-trip |
| K2  | a signed-in buyer, the same                                                      | the same order; the record is the account's                                                           | happy              |
| K3  | the same key with another email                                                  | 422 `idempotency.key_reused`; one order                                                               | validation         |
| K4  | another guest with the same key                                                  | 201, their own order, nothing of the first in the answer                                              | ownership          |
| K5  | a key with no cart cookie                                                        | 400 for the empty cart, and no record                                                                 | validation         |
| K6  | 🔴 two presses with one key at once, met at a rendezvous                         | one order; both answered with it, the second replayed                                                 | conflict           |

**Not applicable:** `unauth` (public by design — a guest checkout is the point; S1 is the shop's own
gate), `forbidden` in the capability sense, `notfound` (no id in the path), `ownership` (the cart
cookie selects the cart, as in `GET_cart.md`; the order's ownership question begins at the endpoints
that act on it — see `POST_checkout_orderId_pay.md`), `list`, `locale`, `ratelimit` (the
`public-unauthenticated` tier; the bespoke 20/minute belongs to `/pay`).

## A product sold by variant (M79 T79.5)

Every step from cart to order acts on the unit a line names: the hold, the sale and the restock of
size M leave size L alone. Checkout keys its money by line, so two sizes of one product are two
priced lines. A variant retired while it sat in a cart is refused before anything is held, naming the
product, so a customer about to pay is not charged for a shorter order than the one they saw. S20 to
S25 are held by `test/endpoint/checkout/variants.test.ts`, with both sizes in every case.
