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
  - checkout_guest_contact
  - reserve_ttl_hours
  - shipping_free_threshold_basis
i18n: n/a
notes: "🔴 Issue #863 — a repeated checkout on the same cart now supersedes the first, unpaid order (cancelled as superseded) instead of making a SECOND one; with the same Idempotency-Key, the repeat is answered with the first order. Count orders FOR THE CART; a global count is a different question wearing the same shape."
perf:
  notBenchable: "places an order from a cart: every request changes what the next one finds (the cart, its reservations, each piece's availability), so no two requests measure the same operation; the placement's cost is held by the query and write budgets"
---

# POST /checkout/ — scenarios

- **Auth:** public (`authenticateOptional`) · **Feature:** `checkout`
- **Settings:** `checkout_guest_enabled`, `checkout_guest_contact`, `reserve_ttl_hours`
- **Test:** `test/endpoint/checkout/create.test.ts`

The single most consequential write in the product: it takes money's word for it, freezes the rules
that produced the total, and holds the stock.

A method's "free over X" is measured against the shipped lines before the basket's codes take their
discount, unless the shop's `shipping_free_threshold_basis` is `after_discount`; then after it, with
the discount `GET /cart/shipping-quote` reads, so the quote and the fee agree
(`test/endpoint/cart/free-shipping.test.ts` S3, S4).

## 🔴 A repeated checkout makes a second order — issue #863

_History. A held piece is now claimed by one order (the holds move to it), and a later checkout
of the same basket supersedes the unpaid one (below). What follows is the defect as it was found._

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

This answers a repeat with the first order for a client that sends the key. A client that sends none
is answered as below: its second checkout supersedes the first order.

- **Whose record.** A signed-in buyer's is the account's, as on every other route. A guest's is named
  by the SHA-256 of this storefront's cart token; the token is in no column. A guest without a cart
  cookie has no cart to check out and is served without a record. The route opts in by naming its
  guest (`idempotency.guestOwner`); the plugin refuses any other route that is not authenticated.
- **The storefront is part of the attempt.** The fingerprint carries the storefront's organisation,
  so one person's key sent again on another storefront is refused, never answered with the first
  shop's order.
- **The answer is kept secret-boxed**: it is an order with an address, an email and a phone.
- **A guest who signs in between the two presses** is a new owner, so the second press runs. Signing
  in merges the guest's basket into the account's, and the account claims the guest's unpaid order
  of it with it (#277), so the second press supersedes it as below, or is refused 409
  `checkout.payment_in_flight` while its payment is at a gateway.

K1 to K6 are held by `test/endpoint/checkout/idempotency.test.ts`; the registration rule and the
storefront by `test/integration/idempotency-key.test.ts`.

## A new checkout of a basket supersedes its unpaid order (#275)

A buyer who goes back and changes the delivery, the address or a quantity checks out again. The
first order was holding the basket's pieces, so the second was refused on the buyer's own piece
(409 `checkout.piece_unavailable`), and a basket holding nothing got a second order beside the first.

Now each unpaid order of this buyer from this basket is cancelled first, through the workflow's own
route to a cancelled state, as the system with the reason `superseded`
(`src/services/checkout/supersede.ts`):

- **What it gives back:** what that route returns: its pieces, its delivery seat, its store-credit
  hold and its coupon uses. The new order then holds and claims them as any checkout does.
- **What is written:** the move on the order's timeline (actor `system`, from, to) and in its
  history, and once the new order exists, a `superseded` event naming it.
- **Who is told:** nobody. The buyer is placing the order that replaces it.

The match is the basket's id and its owner: the account, or the hash of the guest's cart token.

**Refused, with the earlier order's id and number, nothing cancelled:** 409
`checkout.payment_in_flight` when money for it may still arrive (an IN attempt PENDING at a gateway
or CLAIMED with a receipt, or a deposit taken), and when its workflow has no route to cancel it or a
guard refuses. The buyer finishes or withdraws that payment, then checks out again.

**When it runs.** After the refusals that need nothing the earlier order holds: consent, email, the
address's place, a membership, a retired variant. A checkout refused for those leaves it as it was.
It runs before the basket is priced, because a code limited to one use, priced while the earlier
order still holds that use, is dropped from the basket. So a refusal that comes from pricing (the
total changed, a delivery method that no longer fits) comes after the earlier order is cancelled;
the basket is untouched and the buyer checks out again.

**Two at once.** Two second checkouts both find the earlier order. The workflow's move is a
conditional write, so one cancels it and the other is answered 409 `checkout.in_progress`. That
answer names no order: the other request has cancelled the earlier one and has not placed its own
yet. Of two first checkouts the second is refused inside its own transaction, once the first has
committed, so there `details.orderId` and `details.orderNumber` name the order the other request
placed, when it is this buyer's (the account, or the hash of the guest's cart token). Without them, a
client reads the order from the other request's own 201, or from `GET /me/orders/` a moment later.
Left as they were:

- **A basket's first two checkouts at once**, which find no earlier order. A piece is claimed once
  (S4b); a basket holding nothing can still get two orders, which the `Idempotency-Key` covers.
- **A payment started on the earlier order** in the moment between this check and its cancellation.
  A gateway's confirmation for a cancelled order is not applied: the attempt is marked and the
  operators are told (`afterConfirmed` in `src/services/order/order-payable-kind.ts`), as for an order
  the 48-hour sweep cancelled while its payer was at the gateway.
- **A guest who signed in** (#277). The merge at sign-in claims the guest's unpaid orders of that
  basket: in a state of the workflow's PENDING category, unpaid or part paid, of the same storefront,
  and proved by the basket's own token, never by an email. Each is given the account and moved to
  the account's basket, with a `claimed_by_account` entry on its timeline, so the account's next
  checkout supersedes it. A paid or cancelled guest order, and another storefront's, stay where they
  are. G1 to G3 are held by `test/endpoint/checkout/guest-claim.test.ts`; G1 was seen failing first
  with the 409 `checkout.piece_unavailable` it answered before.

A replay of the earlier checkout's `Idempotency-Key` still answers its first `201`, the order now
cancelled. U1 to U8 are held by `test/endpoint/checkout/supersede.test.ts`.

## The email of an account that has none (#279, F-205)

A signed-in buyer's order takes the account's email. An account made by phone alone has none, and the
body's `email` was ignored, so such a buyer could not check out (400 `checkout.email_required`). Now:

- **The body's `email` stands in for the account's** when the account has none. It is kept on the
  order only. The account is never given an email its owner did not give it; adding one to the
  account, verified, is the account's own route.
- **Without one, the account's confirmed phone is the order's contact** (#68, below); with neither,
  422 `checkout.account_email_required`, with the `email` field named: a field to
  fill in, not a malformed request.
- **An account that has an email keeps it.** A body `email` beside it is ignored, so a request cannot
  send another person's receipts somewhere else.
- **A guest is answered as before:** 400 `checkout.email_required` without one.

E1 to E4 are held by `test/endpoint/checkout/account-email.test.ts`.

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

| #   | Given / When                                                                                                                                      | Then                                                                                                                                        | Class                  |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| S1  | guest checkout off, then on                                                                                                                       | **403**, no order; then 201 and exactly one order for the cart                                                                              | feature-gate           |
| S2  | a guest basket with an address and consent                                                                                                        | 201; email, state and line on the rows                                                                                                      | happy + round-trip     |
| S3  | a second input — private pickup, no address                                                                                                       | 201; one order                                                                                                                              | happy                  |
| S4  | the same cart checked out twice                                                                                                                   | 201; the first order cancelled as `superseded`, one live order, the piece held once, by the second                                          | conflict               |
| S5  | an empty cart                                                                                                                                     | 400; no order                                                                                                                               | validation             |
| S6  | consent withheld; then home delivery with no address                                                                                              | refused both times; no order and no hold                                                                                                    | validation             |
| S7  | no `shippingMethodId` on a physical basket; a stray property                                                                                      | 400 `BAD_REQUEST` (service) then 400 `REQUEST_VALIDATION` (schema); no order                                                                | validation             |
| S8  | 🔴 a successful order                                                                                                                             | `rulesSnapshot` is on the row and **not** on the wire                                                                                       | round-trip + pii       |
| S9  | 🔴 a piece already reserved by ANOTHER cart                                                                                                       | 409, and **no order** — a one-of-one piece cannot be sold twice                                                                             | conflict               |
| S10 | the response body                                                                                                                                 | `no-store`; no credential material, no internal annotations, no shop configuration                                                          | pii                    |
| S11 | a download, and nothing said about where the customer is (#1324)                                                                                  | 422 naming `billingCountry`; no order                                                                                                       | validation             |
| S12 | a download, `billingCountry` FR, an Italian shop                                                                                                  | 201; taxed at the French rate                                                                                                               | happy                  |
| S13 | a download, the country from the header the shop named; then from one it did not                                                                  | 201 at the French rate; 422 for the header nobody named                                                                                     | happy + validation     |
| S14 | a download, a shop that has not declared where it sells from                                                                                      | 201, as before                                                                                                                              | happy                  |
| S15 | `billingCountry` that is not two letters                                                                                                          | 400 `REQUEST_VALIDATION`                                                                                                                    | validation             |
| S20 | sizes M and L of one product in the cart                                                                                                          | 201; two order lines, each with its unit and its own money; both sizes held for the order                                                   | happy                  |
| S21 | M bought, paid, then cancelled, with L beside it                                                                                                  | M is held, sold, restocked; L is `in_stock` throughout and has no movement                                                                  | round-trip             |
| S22 | M held by one checkout; another cart takes L                                                                                                      | 201 for both; one hold on each size                                                                                                         | conflict               |
| S23 | M with its own price, L at the product's                                                                                                          | each order line carries the price its cart line showed                                                                                      | happy                  |
| S24 | a variant retired while it is in the cart                                                                                                         | 409 `cart.variant_retired`, naming the product; no order; the cart then drops the line and checks out                                       | conflict               |
| S25 | an order placed before its product was given variants, then paid and cancelled                                                                    | settles and restocks on the unit the line named, which the first variant promoted                                                           | round-trip             |
| S26 | 🔴 a line of 8 whose unit was capped at 4 after it was added                                                                                      | 422 `cart.max_per_order` naming the cap and the product; no order (`order-cap.test.ts` S4)                                                  | validation             |
| K1  | a guest's checkout, then the same request with the same key                                                                                       | 201 twice, the same order, `Idempotent-Replayed: true`; one order; the token in no column                                                   | happy + round-trip     |
| K2  | a signed-in buyer, the same                                                                                                                       | the same order; the record is the account's                                                                                                 | happy                  |
| K3  | the same key with another email                                                                                                                   | 422 `idempotency.key_reused`; one order                                                                                                     | validation             |
| K4  | another guest with the same key                                                                                                                   | 201, their own order, nothing of the first in the answer                                                                                    | ownership              |
| K5  | a key with no cart cookie                                                                                                                         | 400 for the empty cart, and no record                                                                                                       | validation             |
| K6  | 🔴 two presses with one key at once, met at a rendezvous                                                                                          | one order; both answered with it, the second replayed                                                                                       | conflict               |
| U1  | a guest checks out again with another email                                                                                                       | 201; the first cancelled as `superseded` by the system, its timeline names the second; one hold, the second's; no cancellation email        | happy + round-trip     |
| U2  | a signed-in buyer with a code that can be used once                                                                                               | 201; the second order has the discount, the first's use released                                                                            | round-trip             |
| U3  | an attempt PENDING at a gateway for the first order                                                                                               | 409 `checkout.payment_in_flight`, `details.orderId`; nothing cancelled, no second order                                                     | conflict               |
| U4  | a receipt CLAIMED for the first order                                                                                                             | 409 `checkout.payment_in_flight`; nothing cancelled                                                                                         | conflict               |
| U5  | the second checkout without consent                                                                                                               | 400 `checkout.terms_required`; the first order and its hold as they were                                                                    | validation             |
| U6  | another basket's unpaid order                                                                                                                     | left as it was                                                                                                                              | ownership              |
| U7  | 🔴 two second checkouts at once, met at a rendezvous                                                                                              | 201 and 409 `checkout.in_progress` with no `orderId`; the first cancelled once, one live order, one hold                                    | conflict               |
| U8  | 🔴 two first checkouts at once of a basket of services, which holds no stock, both let into the write together                                    | 201 and 409 `checkout.in_progress`, whose `details.orderId` and `orderNumber` are the order placed; one order                               | conflict               |
| U9  | 🔒 another person's order on the basket, written while this checkout runs                                                                         | 409 `checkout.in_progress` naming neither its id nor its number                                                                             | isolation              |
| L1  | 🔴 an address with `label`; the buyer reads the order, an operator reads it, sends the same address again, then another (`address-label.test.ts`) | the buyer's `shipTo` carries it, the operator's answer nowhere; the repeat changes nothing and tells nobody; the corrected address has none | round-trip + isolation |
| E1  | a phone-only account sends `email`                                                                                                                | 201; the order has it, lower-cased; the account still has no email                                                                          | happy                  |
| E2  | a phone-only account sends none                                                                                                                   | 422 `checkout.account_email_required`, `fieldKeys.email`; no order                                                                          | validation             |
| E3  | an account with an email sends another                                                                                                            | 201; the order has the account's                                                                                                            | happy                  |
| E4  | a guest sends none                                                                                                                                | 400 `checkout.email_required`, as before                                                                                                    | validation             |

## The courier's pin and second number (#66)

Held in `test/endpoint/checkout/address-location.test.ts`.

| #   | Given / When                         | Then                                     | Class        |
| --- | ------------------------------------ | ---------------------------------------- | ------------ |
| L6  | an address with a pin and a landline | 201, both frozen on the order's `shipTo` | `round-trip` |
| L7  | half a pin                           | 422 by the missing half, no order        | `validation` |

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

## Buying with a phone and no email (#68)

An order keeps the contact it was placed with: `email`, `phone` in E.164, or both, and the table
refuses one with neither (`orders_contact_present`). An account with no email buys with its phone,
**only once the account proved it**: a number an operator typed may be a stranger's, and an order's
notices say what somebody bought. A guest gives what `checkout_guest_contact` asks for.

Held by `test/endpoint/checkout/phone-only.test.ts`, through the real `notify()`.

| #   | Given / When                                                                | Then                                                                                                                                 | Class              |
| --- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------ |
| T1  | 🔴 signs in by a code to a mobile, sends an address, is paid, and is erased | 201 with the phone and no email; told by text and in the inbox with nothing skipped; the invoice names the phone; the order keeps it | happy + round-trip |
| T2  | 🔴 the account's phone changes after the order                              | the text goes to the order's number                                                                                                  | happy              |
| T3  | 🔒 an account whose phone nobody confirmed                                  | 422 `checkout.account_email_required`; no order                                                                                      | validation         |
| T4  | a phone-only account sends an email                                         | both kept, both told                                                                                                                 | happy              |
| T5  | a guest, the setting unset or `email`                                       | as before; a phone beside the email is not kept                                                                                      | happy + validation |
| T6  | 🔴 a guest under `phone`: a national number; an email alone; a word         | 201 in E.164; 422 `checkout.phone_required`; 422 `contact.phone_malformed`                                                           | happy + validation |
| T7  | 🔴 a guest under `either`: one, the other, both, neither                    | 201, 201, 201 with both; 422 `checkout.contact_required` naming both                                                                 | happy + validation |
| T8  | a guest with a phone, the text routed, and not routed                       | one text, no other row; no row at all                                                                                                | happy              |
| T9  | 🔴 a guest with only a phone buys a file (`create.test.ts`)                 | 422 `checkout.email_required_for_download`; no order; with an email, 201                                                             | validation         |

## Store credit, purchase after purchase

A customer's cart is one row for every purchase, and each leaves a resolved wallet hold. Held by
`test/integration/wallet-checkout.test.ts`.

| #   | Given / When                                                         | Then                                                                                     |
| --- | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| W1  | 🔴 eleven purchases of one customer, each with `useWallet`           | each is placed and paid; the search for the hold's key costs the same from the second on |
| W2  | a chain of twelve resolved holds made before the cart noted its key  | the next hold continues that chain                                                       |
| W3  | the noted key is behind the chain (an earlier release ran meanwhile) | walked on from; the same end                                                             |
| W4  | 🔴 two presses at once, past eight resolved holds                    | one hold between them                                                                    |
